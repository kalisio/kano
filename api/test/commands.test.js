import fs from 'fs-extra'
import path from 'path'
import { fileURLToPath } from 'url'
import feathers from '@feathersjs/client'
import io from 'socket.io-client'
import chai, { util, expect } from 'chai'
import chailint from 'chai-lint'
import { permissions } from '@kalisio/kdk/core.api.js'
import { createCommandClient } from '@kalisio/feathers-commands/client'
import { createServer, runServer } from '../src/server.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

describe('kano:commands', () => {
  let server, expressServer, app, userService, userObject, otherUserObject,
    userClient, otherUserClient, userAccessToken, otherUserAccessToken, userWindow

  function createClient () {
    const client = feathers()
    const socket = io(app.get('domain'), {
      transports: ['websocket'],
      path: app.get('apiPath') + 'ws'
    })
    client.configure(feathers.socketio(socket))
    client.configure(feathers.authentication({ path: app.get('apiPath') + '/authentication' }))
    return client
  }

  function getCommandsClientService (client) {
    return client.service(app.get('apiPath') + '/commands', { methods: ['patch'], events: ['command'] })
  }

  function getCommandClientsClientService (client) {
    return client.service(app.get('apiPath') + '/command-clients', { methods: ['find', 'get', 'create', 'patch'], events: ['target'] })
  }

  // Open a browser window of a user, ie a client registered to execute the commands of the user
  async function openWindow (client) {
    const window = createCommandClient(getCommandClientsClientService(client))
    await window.register()
    return window
  }

  async function login (client, email) {
    const response = await client.authenticate({ strategy: 'local', email, password: 'Pass;word1' })
    return response.accessToken
  }

  // Send a command like a remote app such as the MCP hub through feathers-distributed,
  // resolves with the response or the raised error
  async function sendCommand (accessToken, command) {
    try {
      return await app.getService('commands').create(command, { fromRemote: true, authentication: { strategy: 'jwt', accessToken } })
    } catch (error) {
      return { error }
    }
  }

  // Call the commands service through the REST API
  async function requestCommandsService (method, accessToken, body) {
    const response = await fetch(app.get('domain') + app.get('apiPath') + '/commands', {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: body ? JSON.stringify(body) : undefined
    })
    return { status: response.status, body: await response.json() }
  }

  before(() => {
    chailint(chai, util)
  })

  it('initialize the server', async () => {
    server = createServer()
    expressServer = await runServer(server)
    app = server.app
    userService = app.getService('users')
  })
  // Let enough time to process
    .timeout(10000)

  it('registers the commands service', () => {
    expect(app.getService('commands')).toExist()
    // Only the commands service is distributed, not its events targeting the clients of users
    expect(app.getService('commands').options.distributedEvents).to.deep.equal([])
  })

  it('creates and connects test users', async () => {
    userObject = await userService.create({
      email: 'commands-user@test.org',
      password: 'Pass;word1',
      name: 'commands-user'
    }, { checkAuthorisation: true })
    otherUserObject = await userService.create({
      email: 'commands-other-user@test.org',
      password: 'Pass;word1',
      name: 'commands-other-user'
    }, { checkAuthorisation: true })
    userClient = createClient()
    userAccessToken = await login(userClient, 'commands-user@test.org')
    otherUserClient = createClient()
    otherUserAccessToken = await login(otherUserClient, 'commands-other-user@test.org')
  })
  // Let enough time to process
    .timeout(10000)

  it('registers the browser window of a user', async () => {
    userWindow = await openWindow(userClient)
    expect(userWindow.isTarget()).to.equal(true)
    const windows = await getCommandClientsClientService(userClient).find({})
    expect(windows).to.deep.equal([{ id: userWindow.getId(), userId: userObject._id.toString(), target: true }])
    // Users only see their own windows
    expect(await getCommandClientsClientService(otherUserClient).find({})).to.deep.equal([])
    let error
    try {
      await getCommandClientsClientService(otherUserClient).patch(userWindow.getId(), { target: true })
    } catch (patchError) {
      error = patchError
    }
    expect(error).toExist()
    expect(error.name).to.equal('NotFound')
  })

  it('forwards a command to the user client and returns its result', async () => {
    const userCommandsService = getCommandsClientService(userClient)
    const otherUserCommandsService = getCommandsClientService(otherUserClient)
    let otherUserReceivedEvent = false
    const otherUserListener = () => { otherUserReceivedEvent = true }
    otherUserCommandsService.on('command', otherUserListener)
    otherUserCommandsService.on('created', otherUserListener)
    otherUserCommandsService.on('patched', otherUserListener)
    let receivedCommand
    const userListener = async (command) => {
      receivedCommand = command
      await userCommandsService.patch(command.id, { result: ['layer1', 'layer2'] })
    }
    userCommandsService.on('command', userListener)
    const response = await sendCommand(userAccessToken, { name: 'getLayers', arguments: {} })
    userCommandsService.removeListener('command', userListener)
    expect(response).to.deep.equal({ name: 'getLayers', result: ['layer1', 'layer2'] })
    expect(receivedCommand.name).to.equal('getLayers')
    // Input defaults are applied by the server
    expect(receivedCommand.arguments).to.deep.equal({ activity: 'map' })
    expect(receivedCommand.userId).to.equal(userObject._id.toString())
    // Let some time for any unexpected event to be received
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(otherUserReceivedEvent).to.equal(false)
    otherUserCommandsService.removeAllListeners()
  })
  // Let enough time to process
    .timeout(5000)

  it('returns the error raised by the user client', async () => {
    const userCommandsService = getCommandsClientService(userClient)
    const userListener = async (command) => {
      await userCommandsService.patch(command.id, { error: 'Cannot find layer' })
    }
    userCommandsService.on('command', userListener)
    const { error } = await sendCommand(userAccessToken, { name: 'showLayer', arguments: { name: 'unknown' } })
    userCommandsService.removeListener('command', userListener)
    expect(error).toExist()
    expect(error.message).to.equal('Cannot find layer')
  })
  // Let enough time to process
    .timeout(5000)

  it('cannot answer to a command of another user', async () => {
    const userCommandsService = getCommandsClientService(userClient)
    const otherUserCommandsService = getCommandsClientService(otherUserClient)
    let answerError
    const userListener = async (command) => {
      try {
        await otherUserCommandsService.patch(command.id, { result: 'hacked' })
      } catch (error) {
        answerError = error
      }
      await userCommandsService.patch(command.id, { result: 'genuine' })
    }
    userCommandsService.on('command', userListener)
    const response = await sendCommand(userAccessToken, { name: 'getLayers' })
    userCommandsService.removeListener('command', userListener)
    expect(response.result).to.equal('genuine')
    expect(answerError).toExist()
    expect(answerError.name).to.equal('NotFound')
  })
  // Let enough time to process
    .timeout(5000)

  it('rejects invalid commands', async () => {
    let response = await sendCommand(userAccessToken, { name: 'showLayer', arguments: {} })
    expect(response.error.name).to.equal('BadRequest')
    response = await sendCommand(userAccessToken, { name: 'unknown' })
    expect(response.error.name).to.equal('NotFound')
  })

  it('fails immediately when no window of the user is open', async () => {
    const { error } = await sendCommand(otherUserAccessToken, { name: 'getLayers' })
    expect(error.name).to.equal('Unavailable')
  })

  it('times out when the target window does not answer', async () => {
    const { error } = await sendCommand(userAccessToken, { name: 'getLayers' })
    expect(error.name).to.equal('Timeout')
  })
  // Let enough time to process
    .timeout(5000)

  it('sends commands to the target window only', async () => {
    // The user opens another window, which becomes the target
    const otherWindowClient = createClient()
    await login(otherWindowClient, 'commands-user@test.org')
    const otherWindow = await openWindow(otherWindowClient)
    expect(otherWindow.isTarget()).to.equal(true)
    // Let the target event reach the first window
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(userWindow.isTarget()).to.equal(false)
    const receivedBy = []
    // Returns the function to stop listening
    const listenWindow = (client, name) => {
      const commandsService = getCommandsClientService(client)
      const listener = async (command) => {
        receivedBy.push(name)
        await commandsService.patch(command.id, { result: name })
      }
      commandsService.on('command', listener)
      return () => commandsService.removeListener('command', listener)
    }
    const stopFirstWindow = listenWindow(userClient, 'first')
    const stopOtherWindow = listenWindow(otherWindowClient, 'other')
    let response = await sendCommand(userAccessToken, { name: 'getLayers' })
    expect(response.result).to.equal('other')
    // The user makes the first window the target again
    await userWindow.makeTarget()
    response = await sendCommand(userAccessToken, { name: 'getLayers' })
    expect(response.result).to.equal('first')
    // When the target window is closed the other one becomes the target
    await otherWindow.makeTarget()
    stopOtherWindow()
    otherWindowClient.io.disconnect()
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(userWindow.isTarget()).to.equal(true)
    response = await sendCommand(userAccessToken, { name: 'getLayers' })
    expect(response.result).to.equal('first')
    expect(receivedBy).to.deep.equal(['other', 'first', 'first'])
    stopFirstWindow()
  })
  // Let enough time to process
    .timeout(10000)

  it('only registers browser windows through real-time connections', async () => {
    const response = await fetch(app.get('domain') + app.get('apiPath') + '/command-clients', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAccessToken}` },
      body: JSON.stringify({ id: 'rest-window' })
    })
    expect(response.status).to.equal(405)
  })

  it('requires authentication', async () => {
    const { status } = await requestCommandsService('POST', 'invalid', { name: 'getLayers' })
    expect(status).to.equal(401)
  })

  it('is not accessible externally except to answer commands', async () => {
    let response = await requestCommandsService('POST', userAccessToken, { name: 'getLayers' })
    expect(response.status).to.equal(405)
    expect(response.body.name).to.equal('MethodNotAllowed')
    response = await requestCommandsService('GET', userAccessToken)
    expect(response.status).to.equal(405)
    // Through websockets as well, calling the method on the raw socket as the client service only declares patch
    const error = await new Promise(resolve => {
      userClient.io.emit('find', app.get('apiPath') + '/commands', {}, socketError => resolve(socketError))
    })
    expect(error).toExist()
    expect(error.name).to.equal('MethodNotAllowed')
  })

  it('only grants commands to authenticated users', async () => {
    const anonymousAbilities = await permissions.defineAbilities(null, app)
    expect(anonymousAbilities.can('service', 'commands')).to.equal(false)
    expect(anonymousAbilities.can('create', 'commands')).to.equal(false)
    const userAbilities = await permissions.defineAbilities(userObject, app)
    expect(userAbilities.can('service', 'commands')).to.equal(true)
    expect(userAbilities.can('create', 'commands')).to.equal(true)
    expect(userAbilities.can('patch', 'commands')).to.equal(true)
    expect(anonymousAbilities.can('service', 'command-clients')).to.equal(false)
    expect(userAbilities.can('service', 'command-clients')).to.equal(true)
    expect(userAbilities.can('create', 'command-clients')).to.equal(true)
  })

  it('lists the commands', async () => {
    const commands = await app.getService('commands').find({ fromRemote: true, authentication: { strategy: 'jwt', accessToken: userAccessToken } })
    expect(commands.map(command => command.name)).to.include('showLayer')
    expect(commands[0].execute).to.equal(undefined)
  })

  it('requires the access token of a user for remote calls', async () => {
    // Simulate calls from a remote app like the MCP hub through feathers-distributed
    const commandsService = app.getService('commands')
    let error
    try {
      await commandsService.find({ fromRemote: true })
    } catch (remoteError) {
      error = remoteError
    }
    expect(error).toExist()
    expect(error.name).to.equal('NotAuthenticated')
    const authentication = { strategy: 'jwt', accessToken: userAccessToken }
    const commands = await commandsService.find({ fromRemote: true, authentication })
    expect(commands.length).to.be.above(0)
    const userCommandsService = getCommandsClientService(userClient)
    const userListener = async (command) => {
      await userCommandsService.patch(command.id, { result: { visible: true } })
    }
    userCommandsService.on('command', userListener)
    const response = await commandsService.create({ name: 'isLayerVisible', arguments: { name: 'roads' } }, { fromRemote: true, authentication })
    userCommandsService.removeListener('command', userListener)
    expect(response).to.deep.equal({ name: 'isLayerVisible', result: { visible: true } })
    error = undefined
    try {
      await commandsService.find({ fromRemote: true, authentication: { strategy: 'jwt', accessToken: 'invalid' } })
    } catch (remoteError) {
      error = remoteError
    }
    expect(error).toExist()
    expect(error.name).to.equal('NotAuthenticated')
  })
  // Let enough time to process
    .timeout(5000)

  // Cleanup
  after(async () => {
    if (userClient) await userClient.logout()
    if (otherUserClient) await otherUserClient.logout()
    if (userObject) await userService.remove(userObject._id, { user: userObject, checkAuthorisation: true })
    if (otherUserObject) await userService.remove(otherUserObject._id, { user: otherUserObject, checkAuthorisation: true })
    if (expressServer) await expressServer.close()
    fs.emptyDirSync(path.join(__dirname, 'logs'))
    await app.db.instance.dropDatabase()
    if (app.db.db('data')) await app.db.db('data').dropDatabase()
    await app.db.disconnect()
  })
})
