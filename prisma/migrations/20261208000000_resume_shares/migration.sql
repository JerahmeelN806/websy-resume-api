CREATE TABLE "ResumeShare" (
    "resumeId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "contactFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResumeShare_pkey" PRIMARY KEY ("resumeId")
);

CREATE UNIQUE INDEX "ResumeShare_slug_key" ON "ResumeShare"("slug");

ALTER TABLE "ResumeShare" ADD CONSTRAINT "ResumeShare_resumeId_fkey"
    FOREIGN KEY ("resumeId") REFERENCES "Resume"("id") ON DELETE CASCADE ON UPDATE CASCADE;
