CREATE TABLE `OrderSearchToken` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `token` VARCHAR(64) NOT NULL,
  UNIQUE INDEX `OrderSearchToken_orderId_token_key` (`orderId`, `token`),
  INDEX `OrderSearchToken_token_orderId_idx` (`token`, `orderId`),
  PRIMARY KEY (`id`),
  CONSTRAINT `OrderSearchToken_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
