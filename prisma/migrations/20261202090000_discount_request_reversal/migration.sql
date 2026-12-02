-- AlterEnum
ALTER TYPE "DiscountRequestStatus" ADD VALUE 'REVERSED';

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'DISCOUNT_REQUEST_REVERSED';

-- AlterTable
ALTER TABLE "discount_requests" ADD COLUMN     "reversalReason" TEXT,
ADD COLUMN     "reversedAt" TIMESTAMP(3),
ADD COLUMN     "reversedByUserId" TEXT;

-- AlterTable
ALTER TABLE "invoice_line_items" ADD COLUMN     "discountRequestId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "invoice_line_items_discountRequestId_key" ON "invoice_line_items"("discountRequestId");

-- AddForeignKey
ALTER TABLE "invoice_line_items" ADD CONSTRAINT "invoice_line_items_discountRequestId_fkey" FOREIGN KEY ("discountRequestId") REFERENCES "discount_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;
