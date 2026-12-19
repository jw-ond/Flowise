const endpoint = 'https://studio.osuite.ai/api/connectors/osuite/mcp'
type Fields = Record<string, unknown>

export function checkedId(value: unknown): string {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,127}$/.test(value)) throw new Error('Invalid ID')
    return value
}

// The hosted connector accepts independent JSON responses for tools/call.
export function connector(token: string) {
    if (!token?.trim()) throw new Error('Missing OSuite connector access token')
    let id = 0
    return async (name: string, args: Fields): Promise<Fields> => {
        const callId = ++id
        const response = await fetch(endpoint, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(15000),
            headers: {
                Authorization: 'Bearer ' + token,
                Accept: 'application/json, text/event-stream',
                'Content-Type': 'application/json',
                'MCP-Protocol-Version': '2025-11-25'
            },
            body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', id: callId, params: { name, arguments: args } })
        })
        if (!response.ok) throw new Error('OSuite HTTP ' + response.status)
        const rpc = (await response.json()) as {
            id: number
            jsonrpc: string
            error?: unknown
            result?: { isError?: boolean; structuredContent?: Fields }
        }
        const data = rpc?.result?.structuredContent
        if (
            rpc?.jsonrpc !== '2.0' ||
            rpc.id !== callId ||
            rpc.error ||
            rpc.result?.isError ||
            !data ||
            data.ok === false ||
            checkedId(data.action_id) !== (args.action_id ?? data.action_id)
        )
            throw new Error('Unconfirmed OSuite response')
        return data
    }
}

export function allowed(data: Fields) {
    return (
        data.status === 'running' &&
        data.may_continue === true &&
        data.approved === true &&
        data.denied === false &&
        data.approval_required === false &&
        data.stop_reason === null &&
        !data.blocked
    )
}
