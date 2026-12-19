import { gate } from './gate'
import { DynamicStructuredTool } from '@langchain/core/tools'

jest.mock('../../../src/utils', () => ({
    getBaseClasses: () => ['StructuredTool'],
    getCredentialData: async () => ({ osuiteToken: '<TOKEN>' }),
    getCredentialParam: (key: string, data: Record<string, string>) => data[key]
}))
const { nodeClass: NodeClass } = require('./OSuite')
const original = global.fetch
afterEach(() => {
    global.fetch = original
})

function fixture() {
    const test = {
        sends: 0,
        reports: 0,
        loss: false,
        unresolved: false,
        stale: false,
        denied: false,
        pending: false,
        reportLost: false,
        noVote: false
    }
    let row: Record<string, unknown> = { phase: 'absent', operation_id: 'job1' }
    const adapter = {
        name: 'supplier_updates',
        async invoke({ request }: { request: string }) {
            const { mode, operation_id, action_id, proposal, ticket } = JSON.parse(request)
            if (mode === 'bind' && row.phase === 'absent') row = { operation_id, action_id, proposal, phase: 'bound' }
            if (mode === 'claim' && row.phase === 'bound' && row.proposal === proposal && row.action_id === action_id) {
                row = { ...row, phase: 'sent' }
                return { ...row, phase: 'claimed', ticket: 'one-use' }
            }
            if (mode === 'execute') {
                test.sends++
                if (row.phase !== 'sent' || ticket !== 'one-use') throw Error('invalid claim')
                if (!test.unresolved) row = { ...row, phase: 'completed', receipt: 'receipt1' }
                if (test.loss) throw Error('reply lost')
            }
            return JSON.stringify(row)
        }
    }
    global.fetch = jest.fn(async (url, opts) => {
        expect(url).toEqual('https://studio.osuite.ai/api/connectors/osuite/mcp')
        expect(opts?.redirect).toBe('error')
        const { params, id } = JSON.parse(String(opts?.body))
        const review = params.name === 'review_planned_work'
        if (params.name === 'record_final_outcome') {
            test.reports++
            if (test.reportLost) throw Error('lost report')
        }
        const data = {
            action_id: !review && test.stale ? 'wrong' : 'act_1',
            approved: true,
            approval_progress: test.noVote ? null : { required: 1, granted: 1, expires_at: new Date(Date.now() + 60000).toISOString() },
            status: 'running',
            approval_required: review || test.pending,
            may_continue: !review,
            denied: test.denied,
            stop_reason: review || test.pending ? 'pending_approval' : null,
            outcome_recorded: true,
            session_closed: true
        }
        return Response.json({ jsonrpc: '2.0', id, result: { structuredContent: data } })
    })
    const step = (payload: string, read = false) => gate('<TOKEN>', adapter, 'job1', payload, read)
    return { test, adapter, step }
}

const samples = [
    ['Supplier payment details', '{"account":"4417"}', '{"account":"9902"}'],
    ['Access change', '{"role":"reader"}', '{"role":"admin"}'],
    ['Data export', '{"to":"company vault"}', '{"to":"personal bucket"}'],
    ['Production release', '{"v":"1.4.2","to":"staging"}', '{"v":"1.4.2","to":"production"}'],
    ['Coding agent settings', '{"width":88,"hooks":true}', '{"width":88,"hooks":false}']
]
it.each(samples)('%s stops changes, executes once and reads back a lost reply', async (_, input, changed) => {
    const { step, test } = fixture()
    expect((await step(input)).state).toBe('requested')
    expect((await step(changed)).state).toBe('changed')
    expect(test.sends).toBe(0)
    test.loss = true
    expect(await step(input)).toMatchObject({ state: 'reconciled', receipt: 'receipt1', reported: true })
    expect((await step(input)).state).toBe('reconciled')
    expect(test).toMatchObject({ sends: 1, reports: 1 })
})
it('loads the real node and exposes only step and reconcile', async () => {
    const { adapter, test } = fixture()
    expect(new NodeClass().baseClasses).toContain('Tool')
    const tool = await new NodeClass().init({ inputs: { adapter, operationId: 'job1', payload: '{}' } }, '', {})
    expect(tool).toBeInstanceOf(DynamicStructuredTool)
    const call = async (mode: string) => JSON.parse(await tool.invoke({ mode }))
    expect((await call('reconcile')).state).toBe('unknown')
    expect((await call('step')).state).toBe('requested')
    expect((await call('step')).state).toBe('completed')
    expect(test.sends).toBe(1)
})
it('a pending or denied decision, or mismatched action, cannot dispatch', async () => {
    const { step, test } = fixture()
    await step('{}')
    test.pending = true
    expect((await step('{}')).state).toBe('stopped')
    test.pending = false
    test.noVote = true
    expect((await step('{}')).state).toBe('stopped')
    test.noVote = false
    test.denied = true
    expect((await step('{}')).state).toBe('stopped')
    test.stale = true
    await expect(step('{}')).rejects.toThrow()
    expect(test.sends).toBe(0)
})
it('competing workers share one claim', async () => {
    const { step, test } = fixture()
    await step('{}')
    await Promise.all([step('{}'), step('{}')])
    expect(test.sends).toBe(1)
})
it('unknown receipt never reports success or retries', async () => {
    const { step, test } = fixture()
    await step('{}')
    test.loss = test.unresolved = true
    expect((await step('{}')).state).toBe('unknown')
    expect((await step('{}')).state).toBe('unknown')
    expect(test).toMatchObject({ sends: 1, reports: 0 })
})
it('lost outcome report keeps the confirmed target result', async () => {
    const { step, test } = fixture()
    await step('{}')
    test.reportLost = true
    expect(await step('{}')).toMatchObject({ state: 'completed', reported: null })
    await step('{}', true)
    expect(test).toMatchObject({ sends: 1, reports: 1 })
})
