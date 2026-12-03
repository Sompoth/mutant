import { createHash, randomBytes } from 'node:crypto'
export const digest = (secret: string) => createHash('sha256').update(secret).digest('hex')
export const token = () => randomBytes(32).toString('hex')
