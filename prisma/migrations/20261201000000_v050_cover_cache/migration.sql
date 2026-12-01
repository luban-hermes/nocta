-- v0.5.0: content cover images cached locally (<data>/covers), like icons
ALTER TABLE "Content" ADD COLUMN "coverFile" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Content" ADD COLUMN "coverCheckedAt" DATETIME;
