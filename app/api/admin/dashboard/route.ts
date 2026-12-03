import { NextResponse } from "next/server";
import { PaymentStatus, Prisma, TicketStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/security";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getAdminSession();
  if (!session || session.role === "CHECK_IN") return NextResponse.json({ error: "Accès refusé." }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const term = params.get("q")?.trim().slice(0, 100);
  const typeId = params.get("type");
  const statusValue = params.get("status");
  const validStatus = Object.values(TicketStatus).includes(statusValue as TicketStatus) ? statusValue as TicketStatus : undefined;
  const where: Prisma.TicketWhereInput = {
    ...(typeId ? { ticketTypeId: typeId } : {}),
    ...(validStatus ? { status: validStatus } : {}),
    ...(term ? { OR: [
      { number: { contains: term, mode: "insensitive" } },
      { firstName: { contains: term, mode: "insensitive" } },
      { lastName: { contains: term, mode: "insensitive" } },
      { phone: { contains: term } },
    ] } : {}),
  };
  try {
    const [
      ticketCount, presale, entry, used, paidOrders, pendingOrders,
      revenue, types, settings, tickets,
    ] = await Promise.all([
      prisma.ticket.count(),
      prisma.ticket.count({ where: { ticketType: { name: { contains: "prévente", mode: "insensitive" } } } }),
      prisma.ticket.count({ where: { ticketType: { name: { contains: "entrée", mode: "insensitive" } } } }),
      prisma.ticket.count({ where: { status: TicketStatus.USED } }),
      prisma.order.count({ where: { status: PaymentStatus.PAID } }),
      prisma.order.count({ where: { status: PaymentStatus.PENDING } }),
      prisma.payment.aggregate({ where: { status: PaymentStatus.PAID }, _sum: { amount: true } }),
      prisma.ticketType.findMany({ orderBy: { price: "asc" } }),
      prisma.eventSettings.findUnique({ where: { id: "event" } }),
      prisma.ticket.findMany({
        where,
        include: { ticketType: true, order: { select: { status: true, createdAt: true } } },
        orderBy: { createdAt: "desc" },
        take: 200,
      }),
    ]);
    const categorySales = await Promise.all(types.map(async (type) => ({
      name: type.name,
      count: await prisma.ticket.count({ where: { ticketTypeId: type.id } }),
    })));
    return NextResponse.json({
      stats: { ticketCount, presale, entry, used, paidOrders, pendingOrders, revenue: revenue._sum.amount ?? 0 },
      categorySales,
      types,
      settings,
      tickets: tickets.map((ticket) => ({
        id: ticket.id, number: ticket.number, firstName: ticket.firstName, lastName: ticket.lastName,
        phone: ticket.phone, category: ticket.ticketType.name, price: ticket.price, status: ticket.status,
        paymentStatus: ticket.order.status, createdAt: ticket.order.createdAt,
      })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Admin dashboard failed", error);
    return NextResponse.json({ error: "Impossible de charger le tableau de bord." }, { status: 503 });
  }
}
