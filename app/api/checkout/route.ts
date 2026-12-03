import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { PaymentStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { newSecret, sha256 } from "@/lib/security";
import { rateLimit, requestAddress } from "@/lib/rate-limit";
import { WaveSession, waveRequest } from "@/lib/wave";

export const runtime = "nodejs";

const phoneSchema = z.string().trim().min(8).max(20).regex(/^[+\d\s().-]+$/, "Numéro de téléphone invalide.");
const checkoutSchema = z.object({
  firstName: z.string().trim().min(1).max(70),
  lastName: z.string().trim().min(1).max(70),
  phone: phoneSchema,
  email: z.union([z.string().trim().email().max(150), z.literal("")]).optional(),
  ticketTypeId: z.string().min(1).max(40),
  recipients: z.array(z.object({
    firstName: z.string().trim().min(1).max(70),
    lastName: z.string().trim().min(1).max(70),
    phone: phoneSchema,
  })).min(1).max(8),
  acceptedTerms: z.literal(true),
});

type RecipientSnapshot = { firstName: string; lastName: string; phone: string; ticketTypeId: string; price: number };

function pendingReservations(orders: { recipientsJson: string }[], typeId?: string): number {
  return orders.reduce((sum, order) => {
    const recipients = JSON.parse(order.recipientsJson) as RecipientSnapshot[];
    return sum + recipients.filter((person) => !typeId || person.ticketTypeId === typeId).length;
  }, 0);
}

export async function POST(request: Request) {
  const ip = requestAddress(request);
  if (!rateLimit(`checkout:${ip}`, 8, 10 * 60 * 1000)) {
    return NextResponse.json({ error: "Trop de tentatives. Veuillez réessayer dans quelques minutes." }, { status: 429 });
  }
  if (!process.env.WAVE_API_KEY) {
    return NextResponse.json({ error: "Le paiement Wave n’est pas encore configuré. Contactez les organisateurs pour acheter votre ticket." }, { status: 503 });
  }
  if (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 32) {
    return NextResponse.json({ error: "La configuration sécurisée des billets est incomplète." }, { status: 503 });
  }
  const appUrl = process.env.APP_URL;
  if (!appUrl || (process.env.NODE_ENV === "production" && !appUrl.startsWith("https://"))) {
    return NextResponse.json({ error: "L’adresse sécurisée du site n’est pas configurée." }, { status: 503 });
  }

  const parsed = checkoutSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Vérifiez les informations saisies." }, { status: 400 });
  }
  const data = parsed.data;

  try {
    const orderKey = newSecret();
    const reference = `NDJ-${randomUUID()}`;
    const created = await prisma.$transaction(async (tx) => {
      const ticketType = await tx.ticketType.findFirst({ where: { id: data.ticketTypeId, active: true } });
      if (!ticketType) throw new Error("Cette catégorie de ticket n’est plus disponible.");

      const pendingOrders = await tx.order.findMany({
        where: { status: PaymentStatus.PENDING },
        select: { recipientsJson: true },
      });
      const soldForType = await tx.ticket.count({ where: { ticketTypeId: ticketType.id } });
      if (ticketType.capacity !== null && soldForType + pendingReservations(pendingOrders, ticketType.id) + data.recipients.length > ticketType.capacity) {
        throw new Error("Il ne reste pas assez de tickets dans cette catégorie.");
      }

      const settings = await tx.eventSettings.findUnique({ where: { id: "event" } });
      if (settings?.maxTickets !== null && settings?.maxTickets !== undefined) {
        const sold = await tx.ticket.count();
        const reserved = pendingReservations(pendingOrders);
        if (sold + reserved + data.recipients.length > settings.maxTickets) throw new Error("Le nombre maximum de tickets disponibles est atteint.");
      }

      const recipients: RecipientSnapshot[] = data.recipients.map((person) => ({
        ...person,
        phone: person.phone.replace(/[()\s.-]/g, ""),
        ticketTypeId: ticketType.id,
        price: ticketType.price,
      }));
      const totalAmount = ticketType.price * recipients.length;
      const user = await tx.user.create({
        data: {
          firstName: data.firstName,
          lastName: data.lastName,
          phone: data.phone.replace(/[()\s.-]/g, ""),
          email: data.email || null,
        },
      });
      const order = await tx.order.create({
        data: {
          reference,
          accessTokenHash: sha256(orderKey),
          userId: user.id,
          totalAmount,
          recipientsJson: JSON.stringify(recipients),
          payment: { create: { amount: totalAmount, status: PaymentStatus.PENDING } },
        },
      });
      return { order, totalAmount };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    const successUrl = new URL("/commande", appUrl);
    successUrl.searchParams.set("reference", reference);
    successUrl.searchParams.set("access", orderKey);
    const errorUrl = new URL("/commande", appUrl);
    errorUrl.searchParams.set("reference", reference);
    errorUrl.searchParams.set("access", orderKey);
    errorUrl.searchParams.set("retour", "erreur");

    try {
      const session = await waveRequest<WaveSession>("/v1/checkout/sessions", {
        method: "POST",
        body: {
          amount: String(created.totalAmount),
          currency: "XOF",
          client_reference: reference,
          success_url: successUrl.toString(),
          error_url: errorUrl.toString(),
        },
      });
      if (session.amount !== String(created.totalAmount) || session.currency !== "XOF" ||
          session.client_reference !== reference || !session.id || !session.wave_launch_url) {
        throw new Error("Wave a renvoyé une session de paiement incohérente.");
      }
      const launch = new URL(session.wave_launch_url);
      if (launch.protocol !== "https:" || (launch.hostname !== "wave.com" && !launch.hostname.endsWith(".wave.com"))) {
        throw new Error("Lien de paiement Wave invalide.");
      }
      await prisma.$transaction([
        prisma.order.update({ where: { id: created.order.id }, data: { waveSessionId: session.id } }),
        prisma.payment.updateMany({ where: { orderId: created.order.id }, data: { transactionId: `checkout-${session.id}` } }),
      ]);
      return NextResponse.json({ checkoutUrl: session.wave_launch_url });
    } catch (error) {
      await prisma.order.update({ where: { id: created.order.id }, data: { status: PaymentStatus.FAILED } });
      await prisma.payment.updateMany({ where: { orderId: created.order.id }, data: { status: PaymentStatus.FAILED } });
      throw error;
    }
  } catch (error) {
    console.error("Checkout creation failed", error);
    const message = error instanceof Error ? error.message : "Le paiement n’a pas pu être démarré. Veuillez réessayer.";
    return NextResponse.json({ error: message }, { status: message.includes("disponible") || message.includes("atteint") ? 409 : 502 });
  }
}
