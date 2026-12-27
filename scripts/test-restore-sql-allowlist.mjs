import assert from "node:assert/strict";
import { isAllowedRestoreStatement, parseRestoreInsert } from "./lib/restore-sql-import.mjs";

const allowed = [
  "CREATE DATABASE IF NOT EXISTS `restore_stage_1` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci",
  "CREATE DATABASE IF NOT EXISTS `restore_stage_1` CHARACTER SET `utf8mb4` COLLATE `utf8mb4_unicode_ci`",
  "USE `restore_stage_1`",
  "SET NAMES utf8mb4",
  "SET FOREIGN_KEY_CHECKS=0",
  "CREATE TABLE `Product` (`id` varchar(191) NOT NULL, PRIMARY KEY (`id`))",
  "INSERT INTO `Product` (`id`) VALUES ('fixture')",
];
for (const statement of allowed) assert.equal(isAllowedRestoreStatement(statement, "restore_stage_1", "source_test"), true, `expected allowed: ${statement}`);
assert.equal(isAllowedRestoreStatement("USE `source_test`", "restore_stage_1", "source_test"), true);
assert.equal(isAllowedRestoreStatement("USE `unrelated_test`", "restore_stage_1", "source_test"), false);

const rejected = [
  "DROP DATABASE `store_db`",
  "CREATE USER 'attacker'@'%' IDENTIFIED BY 'secret'",
  "GRANT ALL PRIVILEGES ON *.* TO 'attacker'@'%'",
  "INSERT INTO `store_db`.`Product` (`id`) VALUES ('cross-db')",
  "SET GLOBAL general_log=ON",
  "TRUNCATE TABLE `Product`",
  "CALL dangerous_procedure()",
  "INSERT INTO `Product` (`id`) SELECT `id` FROM `store_db`.`Product`",
  "INSERT INTO `Product` (`id`) SELECT `id` FROM `Product`",
  "INSERT INTO Product (id) SELECT id FROM store_db.Product;",
  "INSERT INTO `store_db`.`Product` (`id`) VALUES ('cross-schema')",
  "INSERT INTO `Product` (`id`) VALUES ('fixture') ON DUPLICATE KEY UPDATE `id`='other'",
  "INSERT INTO `Product` (`id` VALUES ('malformed')",
  "INSERT INTO `Product` (`id`) VALUES ('fixture'); DROP TABLE `Product`",
  "INSERT INTO `Product` (`id`) VALUES ('fixture') trailing",
  "INSERT INTO `Product` (`id`) VALUES ('raw\nnewline')",
  "INSERT INTO `Product` (`id`,) VALUES ('fixture', 'extra')",
];
for (const statement of rejected) assert.equal(isAllowedRestoreStatement(statement, "restore_stage_1", "source_test"), false, `expected rejected: ${statement}`);

const allowedTables = ["Product"];
const expectedColumns = ["id"];
const validExporterInsert = "INSERT INTO `Product` (`id`) VALUES ('fixture'),('it\\'s safe'),(X'00ff'),(X'');";
assert.equal(parseRestoreInsert(validExporterInsert)?.tupleCount, 4, "valid exporter-generated VALUES tuples must parse");
assert.equal(isAllowedRestoreStatement(validExporterInsert, "restore_stage_1", "source_test", allowedTables, expectedColumns), true);
assert.equal(isAllowedRestoreStatement("INSERT INTO `Product` (`id`) VALUES ('fixture')", "restore_stage_1", "source_test", ["Category"], expectedColumns), false, "destination must be in the archive table allow-list");
assert.equal(isAllowedRestoreStatement("INSERT INTO `Product` (`id`) VALUES ('fixture')", "restore_stage_1", "source_test", allowedTables, ["name"]), false, "columns must match the created table column list and order");
assert.equal(isAllowedRestoreStatement("INSERT INTO Product (id) SELECT id FROM store_db.Product;", "restore_stage_1", "source_test", allowedTables, expectedColumns), false, "previously accepted cross-schema INSERT ... SELECT must be rejected");

console.log(JSON.stringify({ status: "PASS", allowed: allowed.length + 3, rejected: rejected.length + 4, explicitCrossSchemaSelectRejected: true }, null, 2));
