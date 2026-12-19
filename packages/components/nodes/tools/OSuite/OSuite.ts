import { DynamicStructuredTool } from '@langchain/core/tools'
import { z } from 'zod/v3'
import { ICommonObject, INode, INodeData, INodeParams } from '../../../src/Interface'
import { getBaseClasses, getCredentialData, getCredentialParam } from '../../../src/utils'
import { gate, Target } from './gate'

class OSuiteTool implements INode {
    label = 'OSuite Governed Action'
    name = 'osuiteGovernedAction'
    type = 'OSuiteGovernedAction'
    version = 1
    icon = 'osuite.svg'
    category = 'Tools'
    description = 'Review one fixed request, run after approval and reconcile a lost reply'
    baseClasses = [this.type, 'Tool', ...getBaseClasses(DynamicStructuredTool)]
    credential: INodeParams = { label: 'Connect Credential', name: 'credential', type: 'credential', credentialNames: ['osuiteOAuth'] }
    inputs: INodeParams[] = [
        { label: 'Trusted Adapter Tool', name: 'adapter', type: 'Tool', description: 'Requires lookup, bind, claim and execute modes' },
        { label: 'Business Operation ID', name: 'operationId', type: 'string' },
        { label: 'Fixed Arguments (JSON object)', name: 'payload', type: 'string', rows: 4 }
    ]

    async init(nodeData: INodeData, _: string, options: ICommonObject) {
        const data = await getCredentialData(nodeData.credential ?? '', options)
        const token = getCredentialParam('osuiteToken', data, nodeData)
        const { adapter, operationId, payload } = nodeData.inputs ?? {}
        return new DynamicStructuredTool({
            name: 'osuite_governed_action',
            description: 'Step once for review. Step again after human approval. For uncertain outcomes use reconcile only.',
            schema: z.object({ mode: z.enum(['step', 'reconcile']) }).strict(),
            func: async ({ mode }) =>
                JSON.stringify(await gate(token, adapter as Target, operationId as string, payload as string, mode === 'reconcile'))
        })
    }
}
module.exports = { nodeClass: OSuiteTool }
