import { randomUUID } from "node:crypto";
import { PaymentStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { sha256, ticketQrToken } from "@/lib/security";
import { WaveSession, waveRequest } from "@/lib/wave";

type Recipient = {
  firstName: string;
  lastName: string;
  phone: string;
  ticketTypeId: string;
  price: number;
};

export async function confirmOrderFromWave(session: WaveSession): Promise<boolean> {
  if (session.payment_status !== "succeeded" || session.checkout_status !== "complete") return false;
  const order = await prisma.order.findFirst({ where: { waveSessionId: session.id } });
  if (!order) return false;
  if (
    session.client_reference !== order.reference ||
    session.currency !== "XOF" ||
    Number(session.amount) !== order.totalAmount
  ) {
    console.error("Wave payment details do not match order", order.reference);
    return false;
  }

  await prisma.$transaction(async (tx) => {
    const current = await tx.order.findUniqueOrThrow({ where: { id: order.id } });
    if (current.status === PaymentStatus.PAID) return;

    await tx.order.update({ where: { id: order.id }, data: { status: PaymentStatus.PAID } });
    await tx.payment.upsert({
      where: { orderId: order.id },
      create: {
        orderId: order.id,
        transactionId: session.transaction_id ?? `wave-${session.id}`,
        amount: order.totalAmount,
        status: PaymentStatus.PAID,
        paidAt: new Date(),
      },
      update: { transactionId: session.transaction_id ?? `wave-${session.id}`, status: PaymentStatus.PAID, paidAt: new Date() },
    });

    const recipients = JSON.parse(current.recipientsJson) as Recipient[];
    const event = await tx.eventSettings.findUnique({ where: { id: "event" } });
    const year = event?.eventDate.getUTCFullYear() ?? new Date().getUTCFullYear();
    for (const recipient of recipients) {
      const counter = await tx.counter.upsert({
        where: { id: "ticket-number" },
        create: { id: "ticket-number", value: 1 },
        update: { value: { increment: 1 } },
      });
      const ticketId = randomUUID();
      await tx.ticket.create({
        data: {
          id: ticketId,
          number: `NDJ-${year}-${String(counter.value).padStart(6, "0")}`,
          firstName: recipient.firstName,
          lastName: recipient.lastName,
          phone: recipient.phone,
          price: recipient.price,
          qrTokenHash: sha256(ticketQrToken(ticketId)),
          orderId: order.id,
          ticketTypeId: recipient.ticketTypeId,
        },
      });
    }
  }, { isolationLevel: "Serializable" });
  return true;
}

export async function refreshOrderPayment(orderId: string): Promise<void> {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order?.waveSessionId || order.status !== PaymentStatus.PENDING) return;
  const session = await waveRequest<WaveSession>(`/v1/checkout/sessions/${encodeURIComponent(order.waveSessionId)}`);
  if (session.payment_status === "succeeded") {
    await confirmOrderFromWave(session);
  } else if (session.checkout_status === "expired" || session.payment_status === "cancelled") {
    await prisma.order.updateMany({
      where: { id: order.id, status: PaymentStatus.PENDING },
      data: { status: PaymentStatus.CANCELLED },
    });
    await prisma.payment.updateMany({
      where: { orderId: order.id, status: PaymentStatus.PENDING },
      data: { status: PaymentStatus.CANCELLED },
    });
  }
}
