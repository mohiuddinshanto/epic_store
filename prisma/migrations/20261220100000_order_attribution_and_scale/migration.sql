ALTER TABLE `Order`
  ADD COLUMN `source` VARCHAR(100) NULL,
  ADD COLUMN `medium` VARCHAR(100) NULL,
  ADD COLUMN `campaign` VARCHAR(500) NULL,
  ADD COLUMN `adContent` VARCHAR(500) NULL,
  ADD COLUMN `placement` VARCHAR(200) NULL,
  ADD COLUMN `clickIdType` VARCHAR(16) NULL,
  ADD COLUMN `customerName` VARCHAR(191) NULL,
  ADD COLUMN `customerPhone` VARCHAR(32) NULL,
  ADD INDEX `Order_createdAt_idx` (`createdAt`),
  ADD INDEX `Order_status_createdAt_idx` (`status`, `createdAt`),
  ADD INDEX `Order_paymentStatus_createdAt_idx` (`paymentStatus`, `createdAt`),
  ADD INDEX `Order_source_createdAt_idx` (`source`, `createdAt`),
  ADD INDEX `Order_courierTrackingId_idx` (`courierTrackingId`),
  ADD INDEX `Order_customerPhone_idx` (`customerPhone`),
  ADD INDEX `Order_customerName_idx` (`customerName`);

ALTER TABLE `AbandonedCheckout`
  ADD COLUMN `source` VARCHAR(100) NULL,
  ADD COLUMN `medium` VARCHAR(100) NULL,
  ADD COLUMN `campaign` VARCHAR(500) NULL,
  ADD COLUMN `adContent` VARCHAR(500) NULL,
  ADD COLUMN `placement` VARCHAR(200) NULL,
  ADD COLUMN `clickIdType` VARCHAR(16) NULL,
  ADD COLUMN `sourceData` JSON NULL,
  ADD INDEX `AbandonedCheckout_startedAt_idx` (`startedAt`),
  ADD INDEX `AbandonedCheckout_updatedAt_idx` (`updatedAt`),
  ADD INDEX `AbandonedCheckout_phone_idx` (`phone`);

ALTER TABLE `User`
  ADD INDEX `User_phone_idx` (`phone`);

ALTER TABLE `ActivityLog`
  ADD INDEX `ActivityLog_createdAt_idx` (`createdAt`);
