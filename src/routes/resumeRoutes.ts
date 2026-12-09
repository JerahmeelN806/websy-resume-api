import { Router } from 'express'
import { createResume, deleteResume, duplicateResume, getResume, listResumes, updateResume } from '../controllers/resumeController.js'
import { authenticate } from '../middleware/authenticate.js'
import { exportResumePdf, pdfLimiter } from '../controllers/pdfController.js'
import { getResumeShare, revokeResumeShare, saveResumeShare } from '../controllers/shareController.js'
import { createVersion, getVersion, listVersions, restoreVersion } from '../controllers/versionController.js'

export const resumeRouter = Router()
resumeRouter.use(authenticate)
resumeRouter.get('/', listResumes)
resumeRouter.post('/', createResume)
resumeRouter.post('/:id/pdf', pdfLimiter, exportResumePdf)
resumeRouter.post('/:id/duplicate', duplicateResume)
resumeRouter.get('/:id/sharing', getResumeShare)
resumeRouter.put('/:id/sharing', saveResumeShare)
resumeRouter.delete('/:id/sharing', revokeResumeShare)
resumeRouter.get('/:id/versions', listVersions)
resumeRouter.post('/:id/versions', createVersion)
resumeRouter.get('/:id/versions/:version', getVersion)
resumeRouter.post('/:id/versions/:version/restore', restoreVersion)
resumeRouter.get('/:id', getResume)
resumeRouter.patch('/:id', updateResume)
resumeRouter.delete('/:id', deleteResume)
