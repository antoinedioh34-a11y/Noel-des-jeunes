import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createAdminSession } from "@/lib/security";
import { rateLimit, requestAddress } from "@/lib/rate-limit";

export const runtime = "nodejs";
const schema = z.object({ email: z.string().email().max(150), password: z.string().min(1).max(200) });

export async function POST(request: Request) {
  if (!rateLimit(`admin-login:${requestAddress(request)}`, 6, 15 * 60 * 1000)) {
    return NextResponse.json({ error: "Trop de tentatives. Réessayez plus tard." }, { status: 429 });
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Identifiant ou mot de passe invalide." }, { status: 400 });
  try {
    const admin = await prisma.admin.findUnique({ where: { email: parsed.data.email.toLowerCase() } });
    if (!admin || !(await bcrypt.compare(parsed.data.password, admin.passwordHash))) {
      return NextResponse.json({ error: "Identifiant ou mot de passe invalide." }, { status: 401 });
    }
    await createAdminSession(admin.id, admin.role);
    return NextResponse.json({ role: admin.role });
  } catch (error) {
    console.error("Admin login failed", error);
    return NextResponse.json({ error: "Connexion momentanément indisponible." }, { status: 503 });
  }
}
