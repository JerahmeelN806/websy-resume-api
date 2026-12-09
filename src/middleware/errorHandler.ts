import type { ErrorRequestHandler } from 'express'
import { Prisma } from '../../generated/prisma/client.js'

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return res.status(409).json({ error: { message: 'That value is already in use.' } })
  }

  if (error instanceof SyntaxError && 'status' in error && error.status === 400) {
    return res.status(400).json({ error: { message: 'Invalid JSON request.' } })
  }
  if (error && typeof error === 'object' && 'status' in error && error.status === 413) {
    return res.status(413).json({ error: { message: 'The request is too large.' } })
  }
  console.error('API request failed', error instanceof Prisma.PrismaClientKnownRequestError ? error.code : 'unexpected')
  return res.status(500).json({ error: { message: 'Something went wrong.' } })
}
