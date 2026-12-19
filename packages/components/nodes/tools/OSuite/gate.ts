import { allowed, checkedId, connector } from './mcp'

type Fields = Record<string, unknown>
export type Target = { name: string; invoke(input: { request: string }): Promise<unknown> }

// One operator-selected adapter holds the durable record and the downstream write.
// The agent cannot supply a URL, action ID, payload override or dispatch ticket.
export async function gate(token: string, target: Target, operation: string, payload: string, reconcileOnly: boolean): Promise<Fields> {
    const operation_id = checkedId(operation)
    const name = checkedId(target.name)
    const args = JSON.parse(payload)
    if (!args || Array.isArray(args) || typeof args !== 'object') throw new Error('Expected an argument object')
    const proposal = JSON.stringify({ tool: name, payload })
    const call = connector(token)
    const invoke = async (mode: string, fields: Fields = {}) => {
        const result = await target.invoke({ request: JSON.stringify({ mode, operation_id, ...fields }) })
        const row = typeof result === 'string' ? JSON.parse(result) : result
        if (!row || row.operation_id !== operation_id) throw new Error('Target ID mismatch')
        return row as Fields
    }
    const existing = await invoke('lookup')
    if (existing.phase === 'absent') {
        if (reconcileOnly) return { state: 'unknown', operation_id }
        const review = await call('review_planned_work', {
            goal: 'Review ' + name + ' for ' + operation_id,
            proposed_action: name,
            action_kind: 'api',
            tool_input: { operation_id, arguments: args, proposal }
        })
        if (!allowed(review) && !['pending_approval', 'awaiting_more_approvals'].includes(String(review.stop_reason)))
            return { state: 'stopped', action_id: review.action_id, reason: review.stop_reason }
        const binding = { proposal, action_id: review.action_id }
        const saved = await invoke('bind', binding)
        if (saved.phase !== 'bound' || saved.action_id !== review.action_id || saved.proposal !== proposal)
            throw new Error('Concurrent or conflicting review')
        return { state: 'requested', operation_id, action_id: review.action_id, review_url: review.review_url }
    }
    if (existing.proposal !== proposal) return { state: 'changed', operation_id }
    const action_id = checkedId(existing.action_id)
    const ref = { operation_id, action_id }
    const binding = { action_id, proposal }
    function confirmed(row: Fields) {
        return (
            row.phase === 'completed' &&
            row.proposal === proposal &&
            row.action_id === action_id &&
            typeof row.receipt === 'string' &&
            !!row.receipt.trim()
        )
    }
    if (existing.phase !== 'bound' || reconcileOnly) {
        const audit = await call('open_audit_record', { action_id })
        return {
            ...ref,
            state: confirmed(existing) ? 'reconciled' : 'unknown',
            audit_status: audit.status,
            receipt: confirmed(existing) ? existing.receipt : null,
            replay_url: audit.replay_url
        }
    }
    const decision = await call('check_if_approved', { action_id })
    if (!allowed(decision)) return { ...ref, state: 'stopped', reason: decision.stop_reason, review_url: decision.review_url }

    const votes = decision.approval_progress as { required: number; granted: number; expires_at: string } | undefined
    if (
        !votes ||
        !Number.isInteger(votes.required) ||
        votes.required < 1 ||
        !Number.isInteger(votes.granted) ||
        votes.granted < votes.required ||
        !(Date.parse(votes.expires_at) > Date.now())
    )
        return { ...ref, state: 'stopped', reason: 'fresh_human_approval_required' }

    // Persist the dispatch fence before the write. A lost claim also stops execution.
    const claim = await invoke('claim', binding)
    if (
        !(Date.parse(votes.expires_at) > Date.now()) ||
        claim.phase !== 'claimed' ||
        claim.action_id !== action_id ||
        claim.proposal !== proposal ||
        typeof claim.ticket !== 'string' ||
        !claim.ticket.trim()
    )
        return { ...ref, state: 'unknown' }
    let proof: Fields
    let state = 'completed'
    try {
        proof = await invoke('execute', { ...binding, ticket: claim.ticket })
        if (!confirmed(proof)) throw new Error('Missing receipt')
    } catch {
        state = 'reconciled'
        try {
            proof = await invoke('lookup')
            if (!confirmed(proof)) return { ...ref, state: 'unknown' }
        } catch {
            return { ...ref, state: 'unknown' }
        }
    }
    const outcome = { ...ref, state, receipt: proof.receipt }
    try {
        const report = await call('record_final_outcome', {
            action_id,
            outcome: 'completed',
            summary: 'Target confirmed ' + operation_id,
            observation_basis: 'target_receipt',
            artifacts_created: [String(proof.receipt)]
        })
        return { ...outcome, reported: report.outcome_recorded === true, session_closed: report.session_closed === true }
    } catch {
        return { ...outcome, reported: null }
    }
}
