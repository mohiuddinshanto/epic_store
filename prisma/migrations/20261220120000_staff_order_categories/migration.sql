CREATE TABLE `OrderCategory` (
  `orderId` VARCHAR(191) NOT NULL,
  `categoryId` VARCHAR(191) NOT NULL,
  PRIMARY KEY (`orderId`, `categoryId`),
  INDEX `OrderCategory_categoryId_orderId_idx` (`categoryId`, `orderId`),
  CONSTRAINT `OrderCategory_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
