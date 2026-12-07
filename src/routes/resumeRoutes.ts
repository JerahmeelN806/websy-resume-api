import { Router } from 'express'
import { createResume, deleteResume, duplicateResume, getResume, listResumes, updateResume } from '../controllers/resumeController.js'
import { authenticate } from '../middleware/authenticate.js'
import { exportResumePdf, pdfLimiter } from '../controllers/pdfController.js'

export const resumeRouter = Router()
resumeRouter.use(authenticate)
resumeRouter.get('/', listResumes)
resumeRouter.post('/', createResume)
resumeRouter.post('/:id/pdf', pdfLimiter, exportResumePdf)
resumeRouter.post('/:id/duplicate', duplicateResume)
resumeRouter.get('/:id', getResume)
resumeRouter.patch('/:id', updateResume)
resumeRouter.delete('/:id', deleteResume)
