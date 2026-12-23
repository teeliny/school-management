-- CreateTable
CREATE TABLE "announcements" (
    "id" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "eventDate" DATE,
    "linkUrl" TEXT,
    "linkLabel" TEXT,
    "showFrom" DATE NOT NULL,
    "showUntil" DATE NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "announcements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "announcements_showUntil_idx" ON "announcements"("showUntil");

-- Hand-added: an announcement can't end before it starts.
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_show_window_check" CHECK ("showUntil" >= "showFrom");
