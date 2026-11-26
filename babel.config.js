/* eslint-disable */

module.exports = api => {
  const isNode = api.caller(caller => caller && caller.target === 'node')

  return {
    presets: [
      [
        '@quasar/babel-preset-app',
        {
          ...(isNode ? { targets: { node: 'current' } } : {}),
          include: ['proposal-private-methods']
        }
      ]
    ]
  }
}