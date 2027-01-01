// Verify atomic courier claim on epic_test only. Creates a temp order, claims twice, cleans up.
import { PrismaClient } from "@prisma/client";
const url = process.env.DATABASE_URL || "";
if (!url.includes(":3307/epic_test")) { console.error("Refusing: DATABASE_URL must be epic_test on 3307"); process.exit(1); }
const prisma = new PrismaClient();
const order = await prisma.order.create({ data: { totalAmount: 100, status: "CONFIRMED", paymentStatus: "UNPAID", shippingDetails: { name: "Claim Test", phone: "01700000000", address: "Test address Dhaka" }, orderItems: [], ipAddress: "127.0.0.1", paymentMethod: "COD", subtotal: 100, shippingCharge: 0 } });
async function claim(label) {
  const r = await prisma.order.updateMany({ where: { id: order.id, deletedAt: null, OR: [{ courierName: null }, { courierName: "" }] }, data: { courierName: `Sending:${label}` } });
  return r.count === 1;
}
const [a, b] = await Promise.all([claim("Pathao"), claim("RedX")]);
console.log("simultaneous claims:", a, b, a !== b ? "PASS only one wins" : "FAIL");
const again = await claim("Steadfast");
console.log("second send after claim:", again === false ? "PASS refused" : "FAIL");
await prisma.order.delete({ where: { id: order.id } });
console.log("cleanup done");
await prisma.$disconnect();
