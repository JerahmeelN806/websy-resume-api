ALTER TABLE "Application"
    ADD COLUMN "jobDescription" TEXT,
    ADD COLUMN "jobUrl" TEXT,
    ADD COLUMN "salary" TEXT,
    ADD COLUMN "appliedOn" DATE,
    ADD COLUMN "interviewOn" DATE,
    ADD COLUMN "followUpOn" DATE;

CREATE INDEX "Application_userId_status_idx" ON "Application"("userId", "status");
