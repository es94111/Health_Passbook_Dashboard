const DB_NAME = 'mediprisma-device-keys'
const STORE_NAME = 'keys'

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function readDeviceKey(name: string): Promise<CryptoKey | undefined> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const request = tx.objectStore(STORE_NAME).get(name)
    tx.oncomplete = () => { db.close(); resolve(request.result) }
    tx.onabort = () => { db.close(); reject(tx.error) }
  })
}

/** Choose one non-exportable key even when multiple tabs initialize together. */
export async function storeDeviceKey(name: string, candidate: CryptoKey): Promise<CryptoKey> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const store = tx.objectStore(STORE_NAME)
    const request = store.get(name)
    let key = candidate
    request.onsuccess = () => {
      if (request.result) key = request.result
      else store.add(candidate, name)
    }
    tx.oncomplete = () => { db.close(); resolve(key) }
    tx.onabort = () => { db.close(); reject(tx.error) }
  })
}

export async function removeDeviceKey(name: string): Promise<void> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).delete(name)
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onabort = () => { db.close(); reject(tx.error) }
  })
}
