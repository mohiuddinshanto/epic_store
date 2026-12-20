ALTER TABLE `Product`
  ADD COLUMN `deletedAt` DATETIME(3) NULL,
  ADD INDEX `Product_deletedAt_createdAt_idx` (`deletedAt`, `createdAt`);

CREATE TABLE `ActivityLog` (
  `id` VARCHAR(191) NOT NULL,
  `actorId` VARCHAR(191) NOT NULL,
  `actorName` VARCHAR(191) NOT NULL,
  `actorEmail` VARCHAR(191) NOT NULL,
  `action` VARCHAR(64) NOT NULL,
  `entityType` VARCHAR(64) NOT NULL,
  `entityId` VARCHAR(191) NULL,
  `before` JSON NULL,
  `after` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `ActivityLog_actorId_createdAt_idx` (`actorId`, `createdAt`),
  INDEX `ActivityLog_action_createdAt_idx` (`action`, `createdAt`),
  INDEX `ActivityLog_entityType_createdAt_idx` (`entityType`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
