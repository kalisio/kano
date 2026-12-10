import { disallow } from 'feathers-hooks-common'

// Only the browser windows of users register themselves through their real-time connection,
// the service is not distributed so that remote apps like the MCP hub cannot reach it
export default {
  before: {
    all: [disallow('rest')]
  }
}
