import { INodeCredential, INodeParams } from '../src/Interface'

class OSuiteCredential implements INodeCredential {
    label = 'OSuite'
    name = 'osuiteOAuth'
    version = 1
    description = 'Connector OAuth access token with osuite.runtime.write'
    inputs: INodeParams[] = [{ label: 'Access Token', name: 'osuiteToken', type: 'password' }]
}
module.exports = { credClass: OSuiteCredential }
