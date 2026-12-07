import { NextRequest, NextResponse, after } from "next/server";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { filterPausedBrandIds } from "./intake-guard";
import { scheduleAttachmentResolution } from "@/lib/inbox/media-resolver";
import type { AttachmentContent } from "@/lib/inbox/attachments";
import { INACTIVE_BRAND_INTAKE_RESPONSE } from "./brand-status";
import { findReusableConversation } from "@/lib/smarttalk/conversation-dedupe";
import { resolveToken } from "@/lib/auth/token-crypto";
import { checkBillingFeature } from "@/lib/billing/service";
import { BILLING_FEATURES } from "@/lib/billing/features";
import { upsertRestrictedContact } from "@/lib/smarttalk/contact-privacy";
import { recordContactOverageEvent } from "@/lib/smarttalk/contact-overage";
import { processLeadgenChange } from "@/lib/smarttalk/lead-forms";
import { processWahaWebhookEvent } from "@/lib/waha/webhook-handler";
import type { WahaMessageEvent } from "@/lib/waha/types";
import {
  buildDisplayName,
  extractContactId,
  extractContactName,
  getMessageDirection,
  normalizeChannelKind,
  normalizeId,
  parseMetaMessage,
  pickChannelCandidates,
  type MetaChannelKind,
  type MetaMessagePayload,
  type MetaMessagingEvent,
  type MetaWebhookChangeValue,
  type MetaWebhookEntry,
  type MetaWebhookPayload,
} from "@/lib/smarttalk/meta-parser";
import { understandInboundMedia, inboundContentToText } from "@/lib/chatbot/media-understanding";

type ContactIdentity = {
  name: string | null;
  profile_picture_url: string | null;
};

type MessengerProfileResponse = {
  first_name?: string;
  last_name?: string;
  profile_pic?: string;
  error?: {
    message?: string;
  };
};

type InstagramProfileResponse = {
  name?: string;
  username?: string;
  profile_pic?: string;
  error?: {
    message?: string;
  };
};

type MessengerConversationResponse = {
  data?: Array<{
    participants?: {
      data?: Array<{
        id?: string;
        name?: string;
      }>;
    };
  }>;
  error?: {
    message?: string;
  };
};

type SmarttalkChannel = {
  id: string;
  organization_id: string;
  brand_id: string;
  type: string;
  name: string;
  status: string;
  whatsapp_phone_number_id: string | null;
  whatsapp_business_account_id: string | null;
  whatsapp_phone_number: string | null;
  access_token: string | null;
  access_token_ciphertext: string | null;
  facebook_app_id: string | null;
  meta_business_id: string | null;
  config: Record<string, unknown>;
  connected_at: string | null;
  last_active_at: string | null;
  token_expires_at: string | null;
  created_at: string;
  updated_at: string;
};

function getVerifyToken() {
  return process.env.META_WEBHOOK_VERIFY_TOKEN || "";
}

function getMetaAppSecret(channel: "whatsapp" | "messenger" | "facebook" | "instagram") {
  if (channel === "whatsapp") {
    return process.env.WHATSAPP_APP_SECRET || process.env.META_APP_SECRET || "";
  }
  if (channel === "instagram") {
    // Facebook Login for Business, Messenger e Instagram pertenecen a la
    // misma app de Meta y Meta firma sus webhooks con el App Secret de esa
    // app. `META_IG_APP_SECRET` queda únicamente como compatibilidad para una
    // instalación antigua que no tenga configurado el secreto compartido.
    return process.env.META_APP_SECRET || process.env.META_IG_APP_SECRET || "";
  }
  return process.env.META_APP_SECRET || "";
}

function safeEqualStrings(a: string, b: string) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function verifyMetaSignature(rawBody: string, signatureHeader: string | null, appSecret: string) {
  if (!signatureHeader) return false;
  if (!appSecret) return false;
  const expected = "sha256=" + createHmac("sha256", appSecret).update(rawBody).digest("hex");
  return safeEqualStrings(signatureHeader, expected);
}

async function fetchMessengerProfile(pageToken: string, psid: string): Promise<ContactIdentity | null> {
  const metaVersion = process.env.META_GRAPH_VERSION || "v21.0";
  const fields = "first_name,last_name,profile_pic";
  const url = `https://graph.facebook.com/${metaVersion}/${encodeURIComponent(psid)}?fields=${fields}`;

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${pageToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await response.json()) as MessengerProfileResponse;

  if (!response.ok || data.error) {
    console.warn("[meta-webhook] messenger profile lookup failed", {
      psid,
      error: data.error?.message || `HTTP ${response.status}`,
    });
    return null;
  }

  return {
    name: buildDisplayName(data.first_name, data.last_name),
    profile_picture_url: data.profile_pic || null,
  };
}

export async function fetchInstagramProfile(
  pageToken: string,
  igScopedId: string
): Promise<ContactIdentity | null> {
  const metaVersion = process.env.META_GRAPH_VERSION || "v21.0";
  const fields = "name,username,profile_pic";
  const url = `https://graph.facebook.com/${metaVersion}/${encodeURIComponent(igScopedId)}?fields=${fields}`;

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${pageToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await response.json()) as InstagramProfileResponse;

  if (!response.ok || data.error) {
    console.warn("[meta-webhook] instagram profile lookup failed", {
      igScopedId,
      error: data.error?.message || `HTTP ${response.status}`,
    });
    return null;
  }

  return {
    name: data.name?.trim() || (data.username ? `@${data.username}` : null),
    profile_picture_url: data.profile_pic || null,
  };
}

async function fetchMessengerParticipantIdentity(
  pageId: string,
  pageToken: string,
  psid: string
): Promise<ContactIdentity | null> {
  const metaVersion = process.env.META_GRAPH_VERSION || "v21.0";
  const fields = "participants{id,name}";
  const MAX_PAGES = 5; // hasta 500 conversaciones antes de rendirse
  let url: string | null =
    `https://graph.facebook.com/${metaVersion}/${encodeURIComponent(pageId)}/conversations?fields=${fields}&limit=100`;

  let participant: { id?: string; name?: string } | undefined;

  for (let page = 0; page < MAX_PAGES && url && !participant; page++) {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${pageToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await response.json()) as MessengerConversationResponse & {
      paging?: { next?: string };
    };

    if (!response.ok || data.error) {
      console.warn("[meta-webhook] messenger conversations lookup failed", {
        pageId,
        psid,
        page,
        error: data.error?.message || `HTTP ${response.status}`,
      });
      return null;
    }

    const conversation = data.data?.find((item) =>
      item.participants?.data?.some((entry) => entry.id === psid)
    );
    participant = conversation?.participants?.data?.find((entry) => entry.id === psid);
    url = data.paging?.next || null;
  }

  if (!participant?.name) {
    return null;
  }

  return {
    name: participant.name,
    profile_picture_url: null,
  };
}

async function findMatchingChannel(
  channelKind: MetaChannelKind,
  candidates: string[]
): Promise<SmarttalkChannel | null> {
  const admin = createAdminClient("smarttalk");
  const { data, error } = await admin
    .from("channels")
    .select("*")
    .eq("status", "active")
    .eq("type", normalizeChannelKind(channelKind));

  if (error) {
    console.error("[meta-webhook] error consultando channels", error.message);
    return null;
  }

  // Los canales de una marca pausada quedan fuera antes de intentar la
  // coincidencia. En la práctica la pausa ya los dejó `disconnected` y el
  // filtro de arriba bastaría; esto cubre el caso de un canal que siguiera
  // activo pese a la pausa, y hace que un evento pendiente **anterior** a la
  // pausa tampoco encuentre destino al reprocesarse después.
  const allChannels = (data || []) as SmarttalkChannel[];
  const pausedBrands = await filterPausedBrandIds(
    allChannels.map((channel) => channel.brand_id).filter((id): id is string => Boolean(id))
  );
  const channels = allChannels.filter(
    (channel) => !channel.brand_id || !pausedBrands.has(channel.brand_id)
  );
  const matches: SmarttalkChannel[] = [];
  for (const channel of channels) {
    const config = (channel.config || {}) as Record<string, unknown>;
    const legacyId = typeof config.legacy_id === "string" ? config.legacy_id : null;
    const metaIds = [
      channel.meta_business_id,
      channel.whatsapp_business_account_id,
      channel.whatsapp_phone_number_id,
      legacyId,
    ]
      .filter(Boolean)
      .map((value) => normalizeId(value as string));

    if (candidates.some((candidate) => metaIds.includes(normalizeId(candidate)))) matches.push(channel);
  }

  // A provider asset must resolve to exactly one tenant/brand. Never select
  // the first row when a misconfigured duplicate channel makes the routing
  // ambiguous, otherwise one brand could receive another brand's messages.
  const uniqueMatches = [...new Map(matches.map((channel) => [channel.id, channel])).values()];
  if (uniqueMatches.length > 1) {
    console.error("[meta-webhook] ambiguous channel routing; refusing event", {
      channelKind,
      candidates,
      channelIds: uniqueMatches.map((channel) => channel.id),
      brandIds: uniqueMatches.map((channel) => channel.brand_id),
      organizationIds: uniqueMatches.map((channel) => channel.organization_id),
    });
    return null;
  }
  return uniqueMatches[0] || null;
}

/**
 * ¿Este payload va dirigido, en su totalidad, a marcas inactivas?
 *
 * A diferencia de `findMatchingChannel`, aquí se buscan los canales **sin
 * filtrar por estado**: tras una pausa están `disconnected`, y un filtro por
 * `active` los haría invisibles justo cuando hay que reconocerlos para poder
 * responder «marca inactiva» en vez de encolar un evento que nadie procesará.
 *
 * Sólo devuelve `true` si hay coincidencias y **todas** pertenecen a marcas
 * pausadas. Un payload sin coincidencia alguna sigue su camino normal.
 */
export async function isPayloadForInactiveBrand(
  channelKind: MetaChannelKind,
  payload: MetaWebhookPayload
): Promise<boolean> {
  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  const candidates = [...new Set(entries.flatMap((entry) => pickChannelCandidates(entry)))];
  if (candidates.length === 0) return false;

  const admin = createAdminClient("smarttalk");
  const { data, error } = await admin
    .from("channels")
    .select("id, brand_id, meta_business_id, whatsapp_business_account_id, whatsapp_phone_number_id, config")
    .eq("type", normalizeChannelKind(channelKind));

  if (error || !data) return false;

  const matches = (data as SmarttalkChannel[]).filter((channel) => {
    const config = (channel.config || {}) as Record<string, unknown>;
    const legacyId = typeof config.legacy_id === "string" ? config.legacy_id : null;
    const metaIds = [
      channel.meta_business_id,
      channel.whatsapp_business_account_id,
      channel.whatsapp_phone_number_id,
      legacyId,
    ]
      .filter(Boolean)
      .map((value) => normalizeId(value as string));
    return candidates.some((candidate) => metaIds.includes(normalizeId(candidate)));
  });

  if (matches.length === 0) return false;

  const brandIds = matches
    .map((channel) => channel.brand_id)
    .filter((id): id is string => Boolean(id));
  if (brandIds.length !== matches.length) return false;

  const paused = await filterPausedBrandIds(brandIds);
  return brandIds.every((id) => paused.has(id));
}

async function upsertContactAndConversation(
  channel: SmarttalkChannel,
  contactId: string,
  contactIdentity: ContactIdentity
) {
  const admin = createAdminClient("smarttalk");
  const { data: existingContact } = await admin
    .from("contacts")
    .select("id, name, profile_picture_url, visibility_status")
    .eq("organization_id", channel.organization_id)
    .eq("brand_id", channel.brand_id)
    .eq("wa_id", contactId)
    .maybeSingle();

  let dbContactId = existingContact?.id as string | undefined;

  if (existingContact?.visibility_status === "restricted") {
    await admin
      .from("contacts")
      .update({
        name: contactIdentity.name || undefined,
        last_message_at: new Date().toISOString(),
      })
      .eq("id", existingContact.id);
    return {
      dbContactId: existingContact.id as string,
      conversationId: null,
      unreadCount: 0,
      restricted: true,
    };
  }

  if (!dbContactId) {
    const billingDecision = await checkBillingFeature({
      organizationId: channel.organization_id,
      featureCode: BILLING_FEATURES.CONTACTS_TOTAL,
      requestedUnits: 1,
      source: `webhook/${channel.type}/inbound-contact`,
    });
    if (!billingDecision.allowed) {
      const restrictedContact = await upsertRestrictedContact({
        organizationId: channel.organization_id,
        brandId: channel.brand_id,
        channelId: channel.id,
        externalContactId: contactId,
        name: contactIdentity.name,
        profilePictureUrl: contactIdentity.profile_picture_url,
      });
      console.warn("[billing] inbound contact over limit; preserving webhook", {
        organizationId: channel.organization_id,
        brandId: channel.brand_id,
        channelId: channel.id,
        currentUsage: billingDecision.currentUsage,
        limit: billingDecision.limitValue,
      });
      return {
        dbContactId: restrictedContact.id,
        conversationId: null,
        unreadCount: 0,
        restricted: true,
      };
    }

    const { data: inserted, error } = await admin
      .from("contacts")
      .insert({
        organization_id: channel.organization_id,
        brand_id: channel.brand_id,
        wa_id: contactId,
        name: contactIdentity.name,
        profile_picture_url: contactIdentity.profile_picture_url,
        last_message_at: new Date().toISOString(),
      })
      .select("id")
      .single();
    if (error) throw error;
    dbContactId = inserted?.id as string | undefined;
  } else {
    const updates: Record<string, unknown> = {
      last_message_at: new Date().toISOString(),
    };

    if (contactIdentity.name && contactIdentity.name !== existingContact?.name) {
      updates.name = contactIdentity.name;
    }

    if (
      contactIdentity.profile_picture_url &&
      contactIdentity.profile_picture_url !== existingContact?.profile_picture_url
    ) {
      updates.profile_picture_url = contactIdentity.profile_picture_url;
    }

    await admin
      .from("contacts")
      .update(updates)
      .eq("id", dbContactId);
  }

  if (!dbContactId) {
    throw new Error("Could not upsert Meta contact");
  }

  const reusableConversation = await findReusableConversation({
    organizationId: channel.organization_id,
    contactId: dbContactId,
    channelId: channel.id,
    metadataPatch: {
      channel: channel.type,
      channel_id: channel.id,
      source: channel.type,
    },
  });

  let conversationId = reusableConversation?.id;
  let unreadCount = reusableConversation?.unreadCount ?? 0;

  if (!conversationId) {
    const { data: inserted, error } = await admin
      .from("conversations")
      .insert({
        organization_id: channel.organization_id,
        brand_id: channel.brand_id,
        contact_id: dbContactId,
        channel_id: channel.id,
        status: "open",
        metadata: {
          channel: channel.type,
          channel_id: channel.id,
          source: channel.type,
        },
      })
      .select("id, unread_count")
      .single();
    if (error) throw error;
    conversationId = inserted?.id as string | undefined;
    unreadCount = inserted?.unread_count ?? 0;

    const mergedConversation = await findReusableConversation({
      organizationId: channel.organization_id,
      contactId: dbContactId,
      channelId: channel.id,
      metadataPatch: {
        channel: channel.type,
        channel_id: channel.id,
        source: channel.type,
      },
    });

    conversationId = mergedConversation?.id || conversationId;
    unreadCount = mergedConversation?.unreadCount ?? unreadCount;
  }

  if (!conversationId) {
    throw new Error("Could not upsert Meta conversation");
  }

  return { dbContactId, conversationId, unreadCount, restricted: false };
}

async function persistMessengerLikeWebhook(channelKind: MetaChannelKind, payload: MetaWebhookPayload) {
  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  const admin = createAdminClient("smarttalk");
  let processed = 0;
  const contactProfileCache = new Map<string, ContactIdentity | null>();

  async function resolveContactIdentity(
    channel: SmarttalkChannel,
    contactId: string,
    fallbackName: string | null
  ): Promise<ContactIdentity> {
    if (contactProfileCache.has(contactId)) {
      const cached = contactProfileCache.get(contactId);
      return {
        name: cached?.name || fallbackName,
        profile_picture_url: cached?.profile_picture_url || null,
      };
    }

    let profile: ContactIdentity | null = null;
    const channelToken = resolveToken(channel.access_token_ciphertext, channel.access_token);
    if (channel.type === "facebook_messenger" && channelToken) {
      profile = await fetchMessengerProfile(channelToken, contactId);
      const pageId = typeof channel.config?.legacy_id === "string"
        ? channel.config.legacy_id
        : channel.meta_business_id;
      if (!profile && pageId) {
        profile = await fetchMessengerParticipantIdentity(
          pageId,
          channelToken,
          contactId
        );
      }
    } else if (channel.type === "instagram" && channelToken) {
      profile = await fetchInstagramProfile(channelToken, contactId);
    }

    contactProfileCache.set(contactId, profile);

    return {
      name: profile?.name || fallbackName,
      profile_picture_url: profile?.profile_picture_url || null,
    };
  }

  for (const entry of entries) {
    for (const event of entry.messaging || []) {
      const candidates = pickChannelCandidates(entry);
      const channel = await findMatchingChannel(channelKind, candidates);
      if (!channel) {
        console.warn("[meta-webhook] no matching smarttalk channel", {
          channelKind,
          candidates,
        });
        continue;
      }

      await admin
        .from("channels")
        .update({ last_active_at: new Date().toISOString() })
        .eq("id", channel.id);

      const payloadMessage = event.message || (event.postback
        ? {
            mid: randomUUID(),
            from: event.sender?.id,
            postback: event.postback,
          }
        : null);

      if (!payloadMessage) continue;

      const contactId = extractContactId(event);
      const contactName = extractContactName(event);
      const contactIdentity = await resolveContactIdentity(channel, contactId, contactName);
      const parsed = parseMetaMessage(payloadMessage);
      const providerMessageId = payloadMessage.mid || payloadMessage.id || null;
      const { dbContactId, conversationId, unreadCount, restricted } = await upsertContactAndConversation(
        channel,
        contactId,
        contactIdentity
      );

      if (restricted) {
        await recordContactOverageEvent({
          organizationId: channel.organization_id,
          brandId: channel.brand_id,
          channelId: channel.id,
          contactId: dbContactId,
          source: channel.type === "instagram" ? "instagram" : "messenger",
          providerContactId: contactId,
          providerMessageId,
          messageType: parsed.type,
          contactName: contactIdentity.name,
          payload: payloadMessage as unknown as Record<string, unknown>,
        });
        continue;
      }

      if (!dbContactId || !conversationId) continue;

      const direction = getMessageDirection(event, payloadMessage);
      const providerMessageIdForInsert = providerMessageId || randomUUID();
      const preview = parsed.content.type === "text"
        ? parsed.content.text.slice(0, 100)
        : `[${parsed.type}]`;

      // Insert directly instead of using ON CONFLICT against the partial
      // unique index. A 23505 is the expected duplicate-delivery case.
      const { data: insertedMessage, error: messageError } = await admin
        .from("messages")
        .insert({
          conversation_id: conversationId,
          contact_id: dbContactId,
          direction,
          type: parsed.type,
          content: parsed.content,
          wa_message_id: providerMessageIdForInsert,
          status: direction === "outbound" ? "sent" : "delivered",
          is_bot: false,
        })
        .select("id");

      const isDuplicate = messageError?.code === "23505";
      if (messageError && !isDuplicate) {
        console.error("[meta-webhook] error guardando mensaje", messageError.message);
        throw messageError;
      }

      const duplicateDelivery = isDuplicate || !insertedMessage || insertedMessage.length === 0;

      // Mensaje guardado. Un reenvío duplicado de Meta no vuelve a descargar
      // nada. Para adjuntos entrantes se descarga el medio y se convierte en
      // texto (transcripción / descripción) para que el agente de IA también
      // responda a audios, imágenes y videos. Si eso falla, el medio queda
      // programado para resolverse después sin bloquear.
      let mediaText = "";
      const isAttachment =
        parsed.type !== "text" && parsed.type !== "location" && insertedMessage?.[0]?.id;
      if (!duplicateDelivery && isAttachment) {
        const mediaInput = {
          messageId: insertedMessage![0].id as string,
          organizationId: channel.organization_id,
          brandId: channel.brand_id,
          channelId: channel.id,
          content: parsed.content as AttachmentContent,
        };
        if (direction === "inbound") {
          try {
            mediaText = await understandInboundMedia(mediaInput);
          } catch (e) {
            console.error("[meta-webhook] análisis de medio falló:", e);
            scheduleAttachmentResolution(mediaInput);
          }
        } else {
          scheduleAttachmentResolution(mediaInput);
        }
      } else if (!duplicateDelivery && parsed.type === "location") {
        mediaText = inboundContentToText(parsed.content);
      }

      await admin
        .from("conversations")
        .update({
          unread_count:
            direction === "outbound"
              ? 0
              : duplicateDelivery
                ? unreadCount
                : unreadCount + 1,
          last_message_preview: preview,
          status: "open",
          updated_at: new Date().toISOString(),
        })
        .eq("id", conversationId);

      if (!duplicateDelivery) processed += 1;

      // Agente IA para Messenger/Instagram: los leads entran directo (sin
      // plantilla). Se dispara con mensajes entrantes no duplicados: texto, o
      // el texto derivado de un adjunto. Best-effort — nunca rompe la
      // persistencia del webhook.
      const chatbotText =
        parsed.content.type === "text" ? parsed.content.text : mediaText;
      if (!duplicateDelivery && direction === "inbound" && chatbotText) {
        try {
          const { processIncomingWithChatbot } = await import("@/lib/chatbot/engine");
          await processIncomingWithChatbot({
            conversationId,
            contactWaId: contactId,
            contactId: dbContactId,
            organizationId: channel.organization_id,
            channelId: channel.id,
            messageText: chatbotText,
            messageId: insertedMessage?.[0]?.id as string | undefined,
          });
        } catch (e) {
          console.error("[meta-webhook] chatbot Messenger/IG falló:", e);
        }
      }
    }

    for (const change of entry.changes || []) {
      const value = change.value;
      if (!value) continue;

      const candidates = pickChannelCandidates(entry, value);
      const channel = await findMatchingChannel(channelKind, candidates);
      if (!channel) {
        console.warn("[meta-webhook] no matching smarttalk channel", {
          channelKind,
          candidates,
        });
        continue;
      }

      await admin
        .from("channels")
        .update({ last_active_at: new Date().toISOString() })
        .eq("id", channel.id);

      // Lead Ads: un envío de formulario se vuelve contacto CRM, no chat.
      if (change.field === "leadgen") {
        const leadResult = await processLeadgenChange(channel, value);
        if (leadResult.processed) processed += 1;
        continue;
      }

      // Comentarios de publicaciones y pautas (Facebook "feed", Instagram
      // "comments"): se guardan y, según las reglas de la empresa, se responden
      // en público y se le escribe al interno a quien comentó.
      if (change.field === "feed" || change.field === "comments") {
        try {
          const { parseCommentChange, handleIncomingComment, channelSelfId } = await import(
            "@/lib/social/comments"
          );
          const commentChannel = {
            id: channel.id,
            organization_id: channel.organization_id,
            brand_id: channel.brand_id,
            type: channel.type,
            meta_business_id: channel.meta_business_id,
            access_token: channel.access_token,
            access_token_ciphertext: channel.access_token_ciphertext,
            config: channel.config,
          };
          const selfIds = [channelSelfId(commentChannel), entry.id].filter(Boolean) as string[];
          const parsedComment = parseCommentChange(
            channel.type === "instagram" ? "instagram" : "facebook",
            change.field,
            value as unknown as Record<string, unknown>,
            selfIds
          );
          if (parsedComment) {
            const { brandName } = await import("@/lib/smarttalk/lead-alerts");
            const result = await handleIncomingComment(
              commentChannel,
              parsedComment,
              await brandName(channel.brand_id)
            );
            if (result.stored) processed += 1;
          }
        } catch (e) {
          // Antes se tragaba el error y el evento quedaba "processed" sin
          // guardar el comentario. Relanzar deja la fila en "failed" y el
          // cron la reintenta (handleIncomingComment es idempotente por
          // provider_comment_id).
          console.error("[meta-webhook] comentario falló:", e);
          throw e;
        }
        continue;
      }

      const messages = value.messages || [];
      for (const message of messages) {
        const contactId = extractContactId(
          { sender: { id: message.from }, recipient: { id: entry.id }, message },
          value
        );
        const contactName = extractContactName(
          { sender: { id: message.from }, recipient: { id: entry.id }, message },
          value
        );
        const contactIdentity = await resolveContactIdentity(channel, contactId, contactName);
        const parsed = parseMetaMessage(message);
        const providerMessageId = message.mid || message.id || null;
        const { dbContactId, conversationId, unreadCount, restricted } = await upsertContactAndConversation(
          channel,
          contactId,
          contactIdentity
        );

        if (restricted) {
          await recordContactOverageEvent({
            organizationId: channel.organization_id,
            brandId: channel.brand_id,
            channelId: channel.id,
            contactId: dbContactId,
            source: channel.type === "instagram" ? "instagram" : "messenger",
            providerContactId: contactId,
            providerMessageId,
            messageType: parsed.type,
            contactName: contactIdentity.name,
            payload: message as unknown as Record<string, unknown>,
          });
          continue;
        }

        if (!dbContactId || !conversationId) continue;

        const preview = parsed.content.type === "text"
          ? parsed.content.text.slice(0, 100)
          : `[${parsed.type}]`;

        const waMessageId = providerMessageId || randomUUID();
        const { data: insertedMessage, error: messageError } = await admin
          .from("messages")
          .insert({
            conversation_id: conversationId,
            contact_id: dbContactId,
            direction: message.is_echo ? "outbound" : "inbound",
            type: parsed.type,
            content: parsed.content,
            wa_message_id: waMessageId,
            status: message.is_echo ? "sent" : "delivered",
            is_bot: false,
          })
          .select("id");

        const isDuplicate = messageError?.code === "23505";
        if (messageError && !isDuplicate) {
          console.error("[meta-webhook] error guardando mensaje", messageError.message);
          throw messageError;
        }

        const duplicateDelivery = isDuplicate || !insertedMessage || insertedMessage.length === 0;

        // Mismo criterio que en la rama de `messaging`: guardar primero,
        // resolver el medio después y nunca dos veces el mismo reenvío.
        if (!duplicateDelivery && parsed.type !== "text" && insertedMessage?.[0]?.id) {
          scheduleAttachmentResolution({
            messageId: insertedMessage[0].id as string,
            organizationId: channel.organization_id,
            brandId: channel.brand_id,
            channelId: channel.id,
            content: parsed.content as AttachmentContent,
          });
        }

        await admin
          .from("conversations")
          .update({
            unread_count:
              message.is_echo
                ? 0
                : duplicateDelivery
                  ? unreadCount
                  : unreadCount + 1,
            last_message_preview: preview,
            status: "open",
            updated_at: new Date().toISOString(),
          })
          .eq("id", conversationId);

        if (!duplicateDelivery) processed += 1;
      }

      const statuses = value.statuses || [];
      const { data: channelConversations } = await admin
        .from("conversations")
        .select("id")
        .eq("channel_id", channel.id);
      const channelConversationIds = (channelConversations || []).map(
        (conversation) => conversation.id
      );
      for (const status of statuses) {
        if (!status.id || channelConversationIds.length === 0) continue;
        await admin
          .from("messages")
          .update({ status: status.status === "read" ? "read" : "delivered" })
          .eq("wa_message_id", status.id)
          .in("conversation_id", channelConversationIds);
        // Difusiones: seguimiento por destinatario (entregado / leído / fallido).
        if (status.status === "delivered" || status.status === "read" || status.status === "failed") {
          const { updateRecipientByWamid } = await import("@/lib/broadcasts/engine");
          const err = (status as { errors?: Array<{ code?: number; title?: string }> }).errors?.[0];
          await updateRecipientByWamid(
            status.id,
            status.status,
            err ? `${err.title || "error"} (código ${err.code})` : null
          );
        }
      }
    }
  }

  return processed;
}

export function verifyMetaWebhook(request: NextRequest, channel: "whatsapp" | "messenger" | "facebook" | "instagram") {
  const mode = request.nextUrl.searchParams.get("hub.mode");
  const token = request.nextUrl.searchParams.get("hub.verify_token");
  const challenge = request.nextUrl.searchParams.get("hub.challenge");

  if (mode !== "subscribe") {
    return NextResponse.json(
      { error: "hub.mode invalido", expected: "subscribe", channel },
      { status: 400 }
    );
  }

  const expectedToken = getVerifyToken();
  if (!token || !expectedToken || !safeEqualStrings(token, expectedToken)) {
    return NextResponse.json(
      { error: "hub.verify_token invalido", channel },
      { status: 403 }
    );
  }

  if (!challenge) {
    return NextResponse.json(
      { error: "hub.challenge requerido", channel },
      { status: 400 }
    );
  }

  return new NextResponse(challenge, {
    status: 200,
    headers: { "Content-Type": "text/plain" },
  });
}

export async function receiveMetaWebhook(
  request: NextRequest,
  channel: "whatsapp" | "messenger" | "facebook" | "instagram"
) {
  const appSecret = getMetaAppSecret(channel);
  if (!appSecret) {
    console.error(`[meta-webhook:${channel}] app secret no configurado`);
    return NextResponse.json(
      { error: "Webhook security not configured", channel },
      { status: 500 }
    );
  }

  const rawBody = await request.text();
  const signature = request.headers.get("x-hub-signature-256");

  if (!verifyMetaSignature(rawBody, signature, appSecret)) {
    return NextResponse.json(
      { error: "Invalid signature", channel },
      { status: 401 }
    );
  }

  let payload: MetaWebhookPayload;

  try {
    payload = JSON.parse(rawBody) as MetaWebhookPayload;
  } catch {
    return NextResponse.json(
      { error: "JSON invalido", channel },
      { status: 400 }
    );
  }

  console.log(`[meta-webhook:${channel}]`, {
    entries: Array.isArray(payload.entry) ? payload.entry.length : 0,
    hasSample: Boolean(payload.sample),
  });

  if (payload.sample) {
    console.log(`[meta-webhook-test:${channel}]`, {
      field: payload.sample.field || "unknown",
      sender: payload.sample.value?.sender?.id || "n/a",
      recipient: payload.sample.value?.recipient?.id || "n/a",
    });
    return NextResponse.json({
      received: true,
      channel,
      testPayload: true,
      processed: 0,
    });
  }

  if (channel === "whatsapp") {
    return NextResponse.json({ received: true, channel });
  }

  // Marca inactiva: ni siquiera se encola. Descartar aquí es mejor que dejar
  // el evento pendiente y que el procesador lo ignore después: la cola no
  // acumula trabajo que jamás producirá nada, y el motivo queda en la
  // respuesta en lugar de en un log.
  if (await isPayloadForInactiveBrand(channel, payload)) {
    return NextResponse.json(INACTIVE_BRAND_INTAKE_RESPONSE);
  }

  // Queue persistente: guardamos el evento antes de responder. Si after() falla
  // o el proceso muere, el cron /api/inbox/process-webhook-events lo reintenta.
  const admin = createAdminClient("smarttalk");
  // Dedup a nivel de evento: Meta reintenta webhooks y cada retry insertaba una
  // fila nueva; los side effects no dedupeados (leads, comentarios) se repetían.
  const eventHash = createHash("sha256")
    .update(channel)
    .update(JSON.stringify(payload))
    .digest("hex");
  const { data: eventRow, error: insertError } = await admin
    .from("webhook_events")
    .upsert(
      {
        channel,
        payload: payload as unknown as Record<string, unknown>,
        status: "pending",
        event_hash: eventHash,
      },
      { onConflict: "event_hash", ignoreDuplicates: true }
    )
    .select("id")
    .maybeSingle();

  if (insertError) {
    console.error(`[meta-webhook:${channel}] no pude persistir evento`, insertError.message);
    return NextResponse.json({ error: "queue_write_failed", channel }, { status: 500 });
  }

  if (!eventRow) {
    // Hash ya existente: retry de Meta de un evento ya encolado/procesado.
    return NextResponse.json({ received: true, channel, duplicate: true });
  }

  const eventId = eventRow.id as string;

  // Desacople: Meta requiere 200 en <20s. Procesamos en background con `after`.
  after(async () => {
    // Claim atómico: sin esto el cron podía reclamar la misma fila "pending"
    // mientras este after() la procesaba sin marcarla → doble procesamiento.
    const { data: claimed } = await admin
      .from("webhook_events")
      .update({ status: "processing", processed_at: new Date().toISOString() })
      .eq("id", eventId)
      .eq("status", "pending")
      .select("id");
    if (!claimed || claimed.length === 0) return;
    await processWebhookEventRow({ id: eventId, channel, payload });
  });

  return NextResponse.json({ received: true, channel, queued: true, eventId });
}

/**
 * Procesa una fila de webhook_events y actualiza su estado.
 * Diseñado para ser llamado desde receiveMetaWebhook (fresh) y desde
 * /api/inbox/process-webhook-events (retry de fila persistida).
 */
export async function processWebhookEventRow(event: {
  id: string;
  channel: string;
  payload: MetaWebhookPayload;
}): Promise<{ ok: boolean; processed?: number; error?: string }> {
  const admin = createAdminClient("smarttalk");
  const channel = event.channel as MetaChannelKind;

  // WAHA no usa el formato Meta (sin payload.entry): despachar a su handler
  // propio. Sin este branch, persistMessengerLikeWebhook procesaba 0 entradas
  // sin lanzar error y el evento quedaba "processed" sin crear mensajes.
  if (event.channel === "waha") {
    const result = await processWahaWebhookEvent({
      id: event.id,
      payload: event.payload as unknown as WahaMessageEvent,
      admin,
    });
    if (result.ok) {
      await admin
        .from("webhook_events")
        .update({ status: "processed", processed_at: new Date().toISOString() })
        .eq("id", event.id);
      return { ok: true, processed: 1 };
    }
    console.error(`[meta-webhook:waha] processing failed`, result.error);
    const { data: current } = await admin
      .from("webhook_events")
      .select("attempts")
      .eq("id", event.id)
      .single();
    await admin
      .from("webhook_events")
      .update({
        status: "failed",
        attempts: (current?.attempts ?? 0) + 1,
        last_error: result.error.slice(0, 500),
      })
      .eq("id", event.id);
    return { ok: false, error: result.error };
  }

  try {
    const processed = await persistMessengerLikeWebhook(channel, event.payload);
    await admin
      .from("webhook_events")
      .update({ status: "processed", processed_at: new Date().toISOString() })
      .eq("id", event.id);
    return { ok: true, processed };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : "unknown";
    console.error(`[meta-webhook:${channel}] processing failed`, errorMsg);
    // Incrementar attempts + guardar último error. RPC no disponible → SELECT actual + UPDATE.
    const { data: current } = await admin
      .from("webhook_events")
      .select("attempts")
      .eq("id", event.id)
      .single();
    await admin
      .from("webhook_events")
      .update({
        status: "failed",
        attempts: (current?.attempts ?? 0) + 1,
        last_error: errorMsg.slice(0, 500),
      })
      .eq("id", event.id);
    return { ok: false, error: errorMsg };
  }
}
