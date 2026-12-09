CREATE TABLE "CareerAchievement" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CareerAchievement_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "InterviewPreparation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "applicationId" TEXT,
    "title" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InterviewPreparation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CareerAchievement_userId_fingerprint_key" ON "CareerAchievement"("userId", "fingerprint");
CREATE INDEX "CareerAchievement_userId_category_updatedAt_idx" ON "CareerAchievement"("userId", "category", "updatedAt");
CREATE INDEX "InterviewPreparation_userId_updatedAt_idx" ON "InterviewPreparation"("userId", "updatedAt");
CREATE INDEX "InterviewPreparation_applicationId_idx" ON "InterviewPreparation"("applicationId");
ALTER TABLE "CareerAchievement" ADD CONSTRAINT "CareerAchievement_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InterviewPreparation" ADD CONSTRAINT "InterviewPreparation_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InterviewPreparation" ADD CONSTRAINT "InterviewPreparation_applicationId_fkey"
    FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE SET NULL ON UPDATE CASCADE;
