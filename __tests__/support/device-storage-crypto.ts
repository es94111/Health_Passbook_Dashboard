import { webcrypto } from 'node:crypto'
import { MessageChannel, receiveMessageOnPort } from 'node:worker_threads'
import { IDBFactory } from 'fake-indexeddb'

export function installDeviceStorageCryptoFixtures() {
  const globals = ['crypto', 'indexedDB', 'structuredClone'] as const
  const original = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
  beforeEach(() => {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto })
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() })
    Object.defineProperty(globalThis, 'structuredClone', {
      configurable: true,
      value(value: unknown) {
        const { port1, port2 } = new MessageChannel()
        try {
          port1.postMessage(value)
          return receiveMessageOnPort(port2)?.message
        } finally {
          port1.close()
          port2.close()
        }
      },
    })
  })
  afterEach(() => {
    globals.forEach((name, index) => {
      const descriptor = original[index]
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    })
  })
}
