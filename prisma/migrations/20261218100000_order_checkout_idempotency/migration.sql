ALTER TABLE `Order`
  ADD COLUMN `checkoutSessionId` VARCHAR(64) NULL,
  ADD UNIQUE INDEX `Order_checkoutSessionId_key` (`checkoutSessionId`);
