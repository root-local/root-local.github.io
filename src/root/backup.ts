import { clearFiles, listFiles, MAX_FILE_BYTES, putFile } from '../apps/fatture-mediche/lib/files'
import { clearImages, listImages, putImage } from '../apps/agenda/lib/files'
import { isRecord } from './storage'

/**
 * Master backup of everything root/ keeps in this browser:
 * - every localStorage key under "root/" (toolkit, language, each tool's data);
 * - the attachments of root / fatture-mediche and the note images of root / agenda (IndexedDB;
 *   agenda's ids are prefixed with AGENDA_PREFIX in the file).
 *
 * With a password the content is encrypted with AES-GCM 256, key derived with
 * PBKDF2-SHA256 (600 000 rounds, random salt). All of it runs in the browser
 * (Web Crypto): the password and the data never leave the device.
 */

export const BACKUP_FORMAT = 'root/backup'
export const MAX_BACKUP_BYTES = 400 * 1024 * 1024
const PREFIX = 'root/'
const ITERATIONS = 600_000
const MAX_FILES = 2000
const ID_RE = /^[\w-]{1,80}$/
export const AGENDA_PREFIX = 'agenda--'

interface Payload {
  storage: Record<string, string>
  files: { id: string; type: string; data: string }[]
}

// ---- base64 (chunked: attachments can be several MB) ----

export function toB64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export function fromB64(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// ---- crypto ----

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function encryptText(text: string, password: string, iterations = ITERATIONS) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(password, salt, iterations)
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)))
  return { cipher: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iterations, salt: toB64(salt), iv: toB64(iv), data: toB64(data) }
}

export async function decryptText(box: Record<string, unknown>, password: string): Promise<string> {
  const { salt, iv, data, iterations } = box
  if (typeof salt !== 'string' || typeof iv !== 'string' || typeof data !== 'string') throw new Error('bad-file')
  const it = typeof iterations === 'number' && iterations >= 100_000 && iterations <= 10_000_000 ? iterations : ITERATIONS
  const key = await deriveKey(password, fromB64(salt), it)
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) as BufferSource }, key, fromB64(data) as BufferSource)
    return new TextDecoder().decode(plain)
  } catch {
    throw new Error('wrong-password')
  }
}

// ---- collect / restore ----

function rootKeys(): string[] {
  const keys: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (k?.startsWith(PREFIX)) keys.push(k)
  }
  return keys
}

async function collect(): Promise<Payload> {
  const storage: Record<string, string> = {}
  for (const k of rootKeys()) storage[k] = localStorage.getItem(k) ?? ''
  const files: Payload['files'] = []
  for (const [id, blob] of await listFiles().catch(() => [] as [string, Blob][]))
    files.push({ id, type: blob.type, data: toB64(new Uint8Array(await blob.arrayBuffer())) })
  for (const [id, blob] of await listImages().catch(() => [] as [string, Blob][]))
    files.push({ id: AGENDA_PREFIX + id, type: blob.type, data: toB64(new Uint8Array(await blob.arrayBuffer())) })
  return { storage, files }
}

/** Builds the backup file content (JSON text). */
export async function createBackup(password: string | null): Promise<string> {
  const payload = JSON.stringify(await collect())
  const head = { format: BACKUP_FORMAT, version: 1, createdAt: new Date().toISOString() }
  return JSON.stringify(
    password ? { ...head, encrypted: true, ...(await encryptText(payload, password)) } : { ...head, encrypted: false, payload: JSON.parse(payload) as unknown },
  )
}

/** Reads the outer envelope. Throws 'bad-file'. */
export function readEnvelope(text: string): Record<string, unknown> {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    throw new Error('bad-file')
  }
  if (!isRecord(v) || v.format !== BACKUP_FORMAT) throw new Error('bad-file')
  return v
}

export function validatePayload(v: unknown): Payload {
  if (!isRecord(v) || !isRecord(v.storage) || !Array.isArray(v.files)) throw new Error('bad-file')
  const storage: Record<string, string> = {}
  for (const [k, val] of Object.entries(v.storage)) {
    // Only root/ keys whose value is valid JSON: each tool validates its own data again on load.
    if (!k.startsWith(PREFIX) || k.length > 200 || typeof val !== 'string') continue
    try {
      JSON.parse(val)
      storage[k] = val
    } catch {
      /* skip */
    }
  }
  const files: Payload['files'] = []
  for (const f of v.files.slice(0, MAX_FILES)) {
    if (!isRecord(f) || typeof f.id !== 'string' || !ID_RE.test(f.id) || typeof f.data !== 'string') continue
    if (f.data.length > (MAX_FILE_BYTES * 4) / 3 + 8) continue
    const type = typeof f.type === 'string' && /^(image\/[\w.+-]{1,40}|application\/pdf)$/.test(f.type) ? f.type : 'application/octet-stream'
    files.push({ id: f.id, type, data: f.data })
  }
  return { storage, files }
}

/** Decrypts (if needed) and validates. Throws 'bad-file' or 'wrong-password'. */
export async function openBackup(env: Record<string, unknown>, password: string): Promise<Payload> {
  if (env.encrypted === true) {
    const text = await decryptText(env, password)
    try {
      return validatePayload(JSON.parse(text))
    } catch {
      throw new Error('bad-file')
    }
  }
  return validatePayload(env.payload)
}

/** Replaces all root/ data in this browser with the backup. */
export async function restoreBackup(p: Payload): Promise<void> {
  for (const k of rootKeys()) localStorage.removeItem(k)
  for (const [k, v] of Object.entries(p.storage)) localStorage.setItem(k, v)
  await clearFiles().catch(() => {})
  await clearImages().catch(() => {})
  for (const f of p.files) {
    const blob = new Blob([fromB64(f.data) as BlobPart], { type: f.type })
    if (f.id.startsWith(AGENDA_PREFIX)) {
      // agenda shows its notes as <img>: only the image types it writes itself.
      if (/^image\/(jpeg|png|webp)$/.test(f.type)) await putImage(f.id.slice(AGENDA_PREFIX.length), blob)
    } else await putFile(f.id, blob)
  }
}
