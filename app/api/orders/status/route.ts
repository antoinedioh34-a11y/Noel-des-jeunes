import { NextResponse } from "next/server";
import { PaymentStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { sha256, safeEqual } from "@/lib/security";
import { refreshOrderPayment } from "@/lib/payments";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const reference = url.searchParams.get("reference") ?? "";
  const access = url.searchParams.get("access") ?? "";
  if (!reference || access.length < 24) return NextResponse.json({ error: "Référence de commande invalide." }, { status: 400 });

  try {
    const order = await prisma.order.findUnique({
      where: { reference },
      include: { user: true, tickets: { include: { ticketType: true }, orderBy: { createdAt: "asc" } } },
    });
    if (!order || !safeEqual(order.accessTokenHash, sha256(access))) {
      return NextResponse.json({ error: "Commande introuvable." }, { status: 404 });
    }

    if (order.status === PaymentStatus.PENDING) await refreshOrderPayment(order.id);
    const current = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { user: true, tickets: { include: { ticketType: true }, orderBy: { createdAt: "asc" } } },
    });
    return NextResponse.json({
      status: current.status,
      totalAmount: current.totalAmount,
      eventDate: (await prisma.eventSettings.findUnique({ where: { id: "event" } }))?.eventDate.toISOString() ?? "2026-12-26T20:00:00.000Z",
      reference: current.reference,
      buyer: { firstName: current.user.firstName, lastName: current.user.lastName },
      tickets: current.tickets.map((ticket) => ({
        id: ticket.id,
        number: ticket.number,
        firstName: ticket.firstName,
        lastName: ticket.lastName,
        type: ticket.ticketType.name,
        price: ticket.price,
        pdfUrl: `/api/tickets/${encodeURIComponent(ticket.id)}/pdf?reference=${encodeURIComponent(reference)}&access=${encodeURIComponent(access)}`,
      })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Could not verify order payment", error);
    return NextResponse.json({ error: "La vérification du paiement est momentanément indisponible." }, { status: 503 });
  }
}
