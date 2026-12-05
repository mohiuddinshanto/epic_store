CREATE TABLE `TrackingSetting` (
  `id` INTEGER NOT NULL DEFAULT 1,
  `googleSiteVerification` VARCHAR(500) NULL,
  `fbDomainVerification` VARCHAR(500) NULL,
  `gtmEnabled` BOOLEAN NOT NULL DEFAULT false,
  `gtmHeaderScript` LONGTEXT NULL,
  `gtmDataLayerEnabled` BOOLEAN NOT NULL DEFAULT false,
  `advancedGtmEnabled` BOOLEAN NOT NULL DEFAULT false,
  `advancedGtmHeaderScript` LONGTEXT NULL,
  `advancedGtmScriptUrl` TEXT NULL,
  `advancedGtmQueryParam` VARCHAR(500) NULL,
  `advancedGtmBodyScript` LONGTEXT NULL,
  `gaEnabled` BOOLEAN NOT NULL DEFAULT false,
  `gaMeasurementId` VARCHAR(100) NULL,
  `gaFirePurchaseFromAdmin` BOOLEAN NOT NULL DEFAULT false,
  `gaPurchaseStatuses` JSON NULL,
  `gaApiSecretEncrypted` TEXT NULL,
  `metaEnabled` BOOLEAN NOT NULL DEFAULT false,
  `metaPixelId` VARCHAR(100) NULL,
  `metaAccessTokenEncrypted` TEXT NULL,
  `metaTestEventCode` VARCHAR(100) NULL,
  `metaSendServerEvents` BOOLEAN NOT NULL DEFAULT false,
  `metaFireBrowserEvents` BOOLEAN NOT NULL DEFAULT false,
  `metaFirePurchaseFromAdmin` BOOLEAN NOT NULL DEFAULT false,
  `metaPurchaseStatuses` JSON NULL,
  `tiktokEnabled` BOOLEAN NOT NULL DEFAULT false,
  `tiktokPixelId` VARCHAR(100) NULL,
  `tiktokAccessTokenEncrypted` TEXT NULL,
  `tiktokTestEventCode` VARCHAR(100) NULL,
  `tiktokSendServerEvents` BOOLEAN NOT NULL DEFAULT false,
  `tiktokFireBrowserEvents` BOOLEAN NOT NULL DEFAULT false,
  `tiktokFirePurchaseFromAdmin` BOOLEAN NOT NULL DEFAULT false,
  `tiktokPurchaseStatuses` JSON NULL,
  `clarityEnabled` BOOLEAN NOT NULL DEFAULT false,
  `clarityProjectId` VARCHAR(100) NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `TrackingPurchaseEvent` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `provider` VARCHAR(16) NOT NULL,
  `status` VARCHAR(16) NOT NULL DEFAULT 'PROCESSING',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `TrackingPurchaseEvent_orderId_provider_key` (`orderId`, `provider`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `TrackingSetting` (`id`, `updatedAt`) VALUES (1, CURRENT_TIMESTAMP(3));UPDATE `TrackingSetting` AS t
JOIN `StoreConfig` AS c ON c.`id` = 'store-config-singleton'
SET
  t.`gaMeasurementId` = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(c.`marketingPixels`, '$.googleAnalyticsId')), 'null'),
  t.`gaEnabled` = COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(c.`marketingPixels`, '$.googleAnalyticsId')), 'null'), '') <> '',
  t.`metaPixelId` = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(c.`marketingPixels`, '$.metaPixelId')), 'null'),
  t.`metaEnabled` = COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(c.`marketingPixels`, '$.metaPixelId')), 'null'), '') <> '',
  t.`metaFireBrowserEvents` = COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(c.`marketingPixels`, '$.metaPixelId')), 'null'), '') <> '',
  t.`tiktokPixelId` = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(c.`marketingPixels`, '$.tiktokPixelId')), 'null'),
  t.`tiktokEnabled` = COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(c.`marketingPixels`, '$.tiktokPixelId')), 'null'), '') <> '',
  t.`tiktokFireBrowserEvents` = COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(c.`marketingPixels`, '$.tiktokPixelId')), 'null'), '') <> '',
  t.`gtmEnabled` = COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(c.`marketingPixels`, '$.gtmId')), 'null'), '') <> '',
  t.`gtmDataLayerEnabled` = COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(c.`marketingPixels`, '$.gtmId')), 'null'), '') <> '',
  t.`gtmHeaderScript` = IF(
    COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(c.`marketingPixels`, '$.gtmId')), 'null'), '') <> '',
    CONCAT('!function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({''gtm.start'':new Date().getTime(),event:''gtm.js''});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!=''dataLayer''?''&l=''+l:'''';j.async=true;j.src=''https://www.googletagmanager.com/gtm.js?id=''+i+dl;f.parentNode.insertBefore(j,f);}(window,document,''script'',''dataLayer'',''', JSON_UNQUOTE(JSON_EXTRACT(c.`marketingPixels`, '$.gtmId')), ''');'),
    NULL
  );
