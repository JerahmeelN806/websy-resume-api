import bcrypt from 'bcrypt'
import { z } from 'zod'

export const newPassword = z.string().min(8).refine(password => Buffer.byteLength(password, 'utf8') <= 72)
export const currentPassword = z.string().min(1).max(1000)
const timingHash = bcrypt.hashSync('websy-non-account-placeholder', 12)
export const comparePassword = (password: string, hash?: string) => bcrypt.compare(password, hash ?? timingHash)
export const hashPassword = (password: string) => bcrypt.hash(password, 12)
