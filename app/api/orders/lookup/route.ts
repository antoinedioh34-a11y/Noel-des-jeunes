import { NextResponse } from "next/server";
import { PaymentStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createOrderDownloadToken } from "@/lib/security";
import { rateLimit, requestAddress } from "@/lib/rate-limit";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!rateLimit(`order-lookup:${requestAddress(request)}`, 8, 10 * 60 * 1000)) {
    return NextResponse.json({ error: "Trop de tentatives. Réessayez plus tard." }, { status: 429 });
  }
  const parsed = z.object({ reference: z.string().trim().min(8).max(60), phone: z.string().trim().min(8).max(20) })
    .safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Référence ou téléphone invalide." }, { status: 400 });
  const phone = parsed.data.phone.replace(/[()\s.-]/g, "");
  try {
    const order = await prisma.order.findFirst({
      where: {
        reference: parsed.data.reference,
        status: PaymentStatus.PAID,
        user: { phone },
      },
      include: { tickets: { include: { ticketType: true }, orderBy: { createdAt: "asc" } } },
    });
    if (!order) return NextResponse.json({ error: "Aucune commande payée ne correspond à ces informations." }, { status: 404 });
    const access = await createOrderDownloadToken(order.id);
    return NextResponse.json({
      tickets: order.tickets.map((ticket) => ({
        number: ticket.number, firstName: ticket.firstName, lastName: ticket.lastName,
        type: ticket.ticketType.name, price: ticket.price,
        pdfUrl: `/api/tickets/${encodeURIComponent(ticket.id)}/pdf?reference=${encodeURIComponent(order.reference)}&access=${encodeURIComponent(access)}`,
      })),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Order lookup failed", error);
    return NextResponse.json({ error: "Recherche momentanément indisponible." }, { status: 503 });
  }
}
