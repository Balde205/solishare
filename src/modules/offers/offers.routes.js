const router = require("express").Router();
const express = require("express");
const crypto = require("crypto");
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
const { z } = require("zod");
const pool = require("../../db");
const { authenticate, allowRoles } = require("../../middleware/auth");
const asyncHandler = require("../../utils/asyncHandler");

const r2Client = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

const isPhase1C2COnly = () => String(process.env.PHASE1_C2C_ONLY || "false").toLowerCase() === "true";

const uuidParamSchema = z.object({ id: z.string().uuid() });

const createSchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().max(2000).optional().default(""),
  category: z.enum(["alimentaire", "materiel"]),
  offer_type: z.enum(["don", "vente_flash"]).default("don"),
  price_cents: z.number().int().min(0).default(0),
  quantity_label: z.string().trim().max(80).optional().default(""),
  photo_url: z.string().url().optional().nullable(),
  longitude: z.number().min(-180).max(180),
  latitude: z.number().min(-90).max(90),
  address_label: z.string().trim().min(3).max(300),
  expires_at: z.string().datetime()
});

router.post("/", authenticate, allowRoles("particulier", "commercant", "association"), asyncHandler(async (req, res) => {
  const d = createSchema.parse(req.body);

  if (isPhase1C2COnly()) {
    if (req.user.role !== "particulier") {
      return res.status(403).json({ error: "Publication réservée aux particuliers en Phase 1." });
    }
    if (d.offer_type !== "don" || d.price_cents !== 0) {
      return res.status(403).json({ error: "Seuls les dons gratuits entre particuliers sont autorisés en Phase 1." });
    }
  }

  if (req.user.role === "particulier" && d.offer_type !== "don") {
    return res.status(403).json({ error: "Un particulier ne peut publier que des dons gratuits." });
  }

  if (req.user.role !== "particulier") {
    const { rows: uRows } = await pool.query(
      "SELECT is_verified, is_active FROM users WHERE id = $1",
      [req.user.id]
    );
    if (!uRows[0] || !uRows[0].is_active) {
      return res.status(403).json({ error: "Votre compte professionnel est suspendu." });
    }
    if (!uRows[0].is_verified) {
      return res.status(403).json({
        error: "Compte professionnel en attente de vérification d'identité par l'équipe SoliShare."
      });
    }
  }

  if (d.offer_type === "don" && d.price_cents !== 0) {
    return res.status(400).json({ error: "Un don doit être gratuit." });
  }
  if (Math.abs(d.latitude) < 0.0001 && Math.abs(d.longitude) < 0.0001) {
    return res.status(400).json({ error: "Coordonnées GPS invalides (point nul)." });
  }
  if (new Date(d.expires_at) <= new Date()) {
    return res.status(400).json({ error: "La date d'expiration doit être future." });
  }

  const finalOfferType = isPhase1C2COnly() ? "don" : d.offer_type;
  const finalPriceCents = isPhase1C2COnly() ? 0 : d.price_cents;

  const { rows } = await pool.query(
    `INSERT INTO offers
      (owner_id, title, description, category, offer_type, price_cents,
       quantity_label, photo_url, position_geo, address_label, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
       ST_SetSRID(ST_MakePoint($9,$10),4326)::geography,$11,$12)
     RETURNING id, title, category, offer_type, price_cents, quantity_label,
       photo_url, address_label, expires_at, status, created_at`,
    [req.user.id, d.title, d.description, d.category, finalOfferType,
     finalPriceCents, d.quantity_label, d.photo_url, d.longitude, d.latitude,
     d.address_label, d.expires_at]
  );
  res.status(201).json({ offer: rows[0] });
}));

// Consultation sans GPS (recherche par ville/texte ou liste) - Audit 3.4
router.get("/", authenticate, asyncHandler(async (req, res) => {
  const q = z.object({
    q: z.string().trim().max(120).optional(),
    category: z.enum(["alimentaire", "materiel"]).optional()
  }).parse(req.query);

  const params = [];
  const filters = ["o.status = 'disponible'", "o.expires_at > NOW()"];
  if (isPhase1C2COnly()) {
    filters.push("o.offer_type = 'don'", "o.price_cents = 0");
  }
  if (q.category) {
    params.push(q.category);
    filters.push(`o.category = $${params.length}`);
  }
  if (q.q) {
    params.push(`%${q.q}%`);
    filters.push(`(o.address_label ILIKE $${params.length} OR o.title ILIKE $${params.length})`);
  }

  const { rows } = await pool.query(
    `SELECT o.id, o.owner_id, o.title, o.description, o.category, o.offer_type, o.price_cents,
       o.quantity_label, o.photo_url, o.address_label, o.expires_at,
       u.full_name AS owner_name
     FROM offers o JOIN users u ON u.id = o.owner_id
     WHERE ${filters.join(" AND ")}
     ORDER BY o.expires_at ASC LIMIT 50`,
    params
  );
  res.json({ count: rows.length, offers: rows });
}));

router.get("/nearby", authenticate, asyncHandler(async (req, res) => {
  const q = z.object({
    longitude: z.coerce.number().min(-180).max(180),
    latitude: z.coerce.number().min(-90).max(90),
    radius_m: z.coerce.number().int().min(100).max(50000).default(2000),
    category: z.enum(["alimentaire", "materiel"]).optional()
  }).parse(req.query);

  const params = [q.longitude, q.latitude, q.radius_m];
  const filters = [
    "o.status = 'disponible'",
    "o.expires_at > NOW()",
    "ST_DWithin(o.position_geo, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $3)"
  ];
  if (isPhase1C2COnly()) {
    filters.push("o.offer_type = 'don'", "o.price_cents = 0");
  }
  if (q.category) {
    params.push(q.category);
    filters.push(`o.category = $${params.length}`);
  }

  const { rows } = await pool.query(
    `SELECT o.id, o.owner_id, o.title, o.description, o.category, o.offer_type, o.price_cents,
       o.quantity_label, o.photo_url, o.address_label, o.expires_at,
       ST_Distance(o.position_geo, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) AS distance_m,
       u.full_name AS owner_name
     FROM offers o JOIN users u ON u.id = o.owner_id
     WHERE ${filters.join(" AND ")}
     ORDER BY distance_m ASC LIMIT 50`,
    params
  );
  res.json({ count: rows.length, offers: rows });
}));

module.exports = router;