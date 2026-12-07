"use client";
import { useState, useEffect } from "react";
import { useCurrentAgent } from "@/hooks/useCurrentAgent";
import { createClient } from "@/lib/supabase/client";
import { ArrowLeft, CreditCard, Check, Crown, Loader2, Receipt, Calendar, Building2, Radio } from "lucide-react";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import type { Organization, Plan, Subscription, Payment } from "@/types/database";
import { PaymentCheckout } from "@/components/billing/PaymentCheckout";
import { SubscriptionLifecycleCard } from "@/components/billing/SubscriptionLifecycleCard";
import { classifyPlanChange } from "@/lib/billing/subscription-ui";
import { useRestrictedLeads } from "@/hooks/useRestrictedLeads";
import type { PaymentGatewayCode } from "@/lib/payments/types";

export const dynamic = "force-dynamic";

function ProgressBar({ current, max, label }: { current: number; max: number | null; label: string }) {
  const unlimited = max === null || max < 0;
  const pct = !unlimited && max > 0 ? Math.min((current / max) * 100, 100) : 0;
  const color =
    pct > 90 ? "bg-red-500" : pct > 70 ? "bg-yellow-500" : "bg-blue-500";
  return (
    <div>
      <div className="flex items-center justify-between text-xs mb-1.5">
        <span className="text-[#8b949e]">{label}</span>
        <span className="text-white font-medium">
          {current.toLocaleString()} / {unlimited ? "Ilimitado" : max.toLocaleString()}
        </span>
      </div>
      <div className="h-2 bg-[#2d333b] rounded-full overflow-hidden">
        <div
          className={`h-full ${color} rounded-full transition-all`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export default function BillingSettingsPage() {
  const { data: currentAgent } = useCurrentAgent();
  const supabase = createClient();

  const [org, setOrg] = useState<Organization | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [enabledGateways, setEnabledGateways] = useState<PaymentGatewayCode[]>([]);
  // Se incrementa tras cancelar o mantener la suscripción para releer el estado
  // desde la base en lugar de adivinarlo en el cliente.
  const [reloadToken, setReloadToken] = useState(0);
  const [usage, setUsage] = useState({
    agents: 0,
    advisors: 0,
    brands: 0,
    channels: 0,
    contacts: 0,
    broadcasts: 0,
    flows: 0,
  });
  const { data: restrictedLeads } = useRestrictedLeads();

  useEffect(() => {
    if (!currentAgent?.organization_id) return;
    async function load() {
      setLoading(true);
      const orgId = currentAgent!.organization_id;

      const [orgRes, plansRes, agentsRes, pendingAgencyUsersRes, advisorsRes, pendingAdvisorsRes, brandsRes, channelsRes, contactsRes, broadcastsRes, flowsRes, subRes, paymentsRes, gatewaysRes] =
        await Promise.all([
          supabase
            .from("organizations")
            .select("id, name, plan_id, onboarding_status, trial_ends_at, created_at, plan:plans!organizations_plan_id_fkey(*, entitlements:plan_entitlements(*))")
            .eq("id", orgId)
            .single(),
          supabase
            .from("plans")
            .select("*, prices:plan_prices(*), entitlements:plan_entitlements(*)")
            .eq("status", "active")
            .eq("is_public", true)
            .order("price_monthly", { ascending: true }),
          supabase.from("agents").select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("member_type", "agency_user"),
          supabase.from("invitations").select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("member_type", "agency_user").eq("status", "pending"),
          supabase.from("agents").select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("member_type", "brand_advisor"),
          supabase.from("invitations").select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("member_type", "brand_advisor").eq("status", "pending"),
          fetch("/api/cm/clients", { cache: "no-store" })
            .then(async (response) => response.ok ? response.json() : { clients: [] })
            .catch(() => ({ clients: [] })),
          supabase
            .from("channels")
            .select("id", { count: "exact", head: true })
            .eq("organization_id", orgId)
            .eq("status", "active"),
          supabase.from("contacts").select("id", { count: "exact", head: true }).eq("organization_id", orgId),
          supabase
            .from("broadcasts")
            .select("id", { count: "exact", head: true })
            .eq("organization_id", orgId)
            .gte("created_at", new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString()),
          supabase.from("chatbot_flows").select("id", { count: "exact", head: true }).eq("organization_id", orgId),
          supabase
            .from("subscriptions")
            .select("*, plan:plans!subscriptions_plan_id_fkey(*, entitlements:plan_entitlements(*))")
            .eq("organization_id", orgId)
            // `cancelled` se incluye para poder ofrecer la reactivación por
            // pago; sin ella la pantalla mostraba "Sin plan" sin explicación.
            .in("status", ["trial", "active", "past_due", "suspended", "cancelled"])
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle(),
          supabase.from("payments").select("*").eq("organization_id", orgId).order("created_at", { ascending: false }).limit(10),
          supabase
            .from("payment_gateway_settings")
            .select("gateway")
            .eq("is_enabled", true)
            .eq("checkout_enabled", true)
            .order("priority"),
        ]);

      if (orgRes.data) setOrg(orgRes.data as unknown as Organization);
      if (plansRes.data) setPlans(plansRes.data as Plan[]);
      if (subRes.data) setSubscription(subRes.data as unknown as Subscription);
      if (paymentsRes.data) setPayments(paymentsRes.data as Payment[]);
      if (gatewaysRes.data) {
        setEnabledGateways(
          (gatewaysRes.data as Array<{ gateway: PaymentGatewayCode }>).map(
            (item) => item.gateway
          )
        );
      }
      setUsage({
        agents: (agentsRes.count ?? 0) + (pendingAgencyUsersRes.count ?? 0),
        advisors: (advisorsRes.count ?? 0) + (pendingAdvisorsRes.count ?? 0),
        brands: Array.isArray(brandsRes?.clients) ? brandsRes.clients.length : 0,
        channels: channelsRes.count ?? 0,
        contacts: contactsRes.count ?? 0,
        broadcasts: broadcastsRes.count ?? 0,
        flows: flowsRes.count ?? 0,
      });
      setLoading(false);
    }
    load();
  }, [currentAgent?.organization_id, reloadToken]);

  // An approved payment creates the subscription first. Prefer that plan and
  // keep organizations.plan_id as a compatibility fallback for legacy data.
  const isSuperAdmin = currentAgent?.is_super_admin === true;
  const isAgencyAdmin = currentAgent?.role === "admin" && currentAgent.member_type === "agency_user";
  const restrictedLeadCount = restrictedLeads?.count ?? 0;
  const pendingActivation =
    !subscription &&
    ["pending_payment", "checkout_started", "payment_rejected", "payment_failed", "payment_expired", "cancelled"].includes(
      org?.onboarding_status || ""
    );
  const currentPlan = isSuperAdmin || subscription?.status === "cancelled"
    ? null
    : subscription?.plan || (pendingActivation ? null : org?.plan) || null;
  const reactivationPlanId =
    subscription?.status === "cancelled"
      ? subscription.plan?.id || org?.plan?.id || null
      : null;
  // D-5: si hay un downgrade programado, se nombra el plan destino en el aviso.
  const pendingPlanName =
    plans.find((plan) => plan.id === subscription?.pending_plan_id)?.name ?? null;
  // Precio mensual vigente en centavos, para clasificar cada plan como subida
  // o bajada. Sin precio comparable no se afirma nada.
  const currentAmountMinor =
    (currentPlan?.prices || []).find(
      (item) => item.is_active && item.billing_interval === "month",
    )?.amount_minor ?? null;
  const entitlementLimit = (featureCode: string, fallback: number | null = null) =>
    currentPlan?.entitlements?.find((item) => item.feature_code === featureCode)?.limit_value ?? fallback;

  if (loading) {
    return (
      <div className="min-h-full bg-[#0d1117] flex items-center justify-center">
        <div className="flex flex-col items-center gap-2 text-[#8b949e]">
          <Loader2 className="h-8 w-8 animate-spin" />
          <span>Cargando...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full bg-[#0d1117]">
      {/* Top Bar */}
      <div className="flex items-center gap-3 px-6 py-4 border-b border-[#2d333b] bg-[#161b22]">
        <Link href="/settings" className="text-[#8b949e] hover:text-white transition-colors">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <div className="flex-1">
          <h1 className="text-xl font-bold text-white">Facturacion y Uso</h1>
          <p className="text-xs text-[#8b949e] mt-0.5">Plan actual, uso de recursos y gestion de suscripcion</p>
        </div>
      </div>

      <div className="p-6 max-w-5xl space-y-6">
        {isAgencyAdmin && restrictedLeadCount > 0 && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-5 py-4 text-sm text-amber-100">
            <p className="font-semibold">Tienes {restrictedLeadCount} lead{restrictedLeadCount === 1 ? "" : "s"} retenido{restrictedLeadCount === 1 ? "" : "s"} por límite de contactos.</p>
            <p className="mt-1 text-amber-100/80">Amplía tu plan o libera un cupo para poder ver sus datos y atenderlos.</p>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
              <Link href="/contacts" className="text-sm font-medium text-amber-200 underline underline-offset-4 hover:text-white">Ver leads retenidos en Contactos</Link>
              <Link href="/settings/billing" className="text-sm font-medium text-amber-200 underline underline-offset-4 hover:text-white">Revisar opciones de plan</Link>
            </div>
          </div>
        )}
        {!isSuperAdmin && (
          <SubscriptionLifecycleCard
            subscription={subscription}
            // Misma regla que el checkout: quien puede contratar un plan es
            // quien puede darlo de baja. La API valida lo mismo.
            isAdmin={currentAgent?.role === "admin"}
            pendingPlanName={pendingPlanName}
            onChanged={() => setReloadToken((token) => token + 1)}
            onRequestPayment={() => {
              document
                .getElementById("planes-disponibles")
                ?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          />
        )}

        {/* Current Plan Card */}
        <div className="bg-[#1a1f2e] border border-[#2d333b] rounded-lg p-5">
          <div className="flex items-start justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-lg bg-blue-600/20 border border-blue-500/30 flex items-center justify-center">
                <Crown className="h-5 w-5 text-blue-400" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-white">{isSuperAdmin ? "Super Admin" : currentPlan?.name || "Sin plan"}</h2>
                <p className="text-sm text-[#8b949e]">
                  {isSuperAdmin
                    ? "Acceso ilimitado de plataforma"
                    : currentPlan
                    ? currentPlan.price_monthly === 0
                      ? "Gratis"
                      : `$${currentPlan.price_monthly}/mes`
                    : "No tienes un plan activo"}
                </p>
              </div>
            </div>
            {org?.trial_ends_at && new Date(org.trial_ends_at) > new Date() && (
              <span className="inline-flex items-center px-2.5 py-1 text-xs font-medium rounded-full bg-yellow-500/20 text-yellow-400 border border-yellow-500/30">
                Trial hasta {new Date(org.trial_ends_at).toLocaleDateString("es-ES")}
              </span>
            )}
          </div>

          {currentPlan && (
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="flex items-center gap-2 text-[#8b949e]">
                <Check className="h-3.5 w-3.5 text-green-400" />
                {currentPlan.max_agents === -1 ? "Usuarios de agencia ilimitados" : `${currentPlan.max_agents} usuarios de agencia`}
              </div>
              <div className="flex items-center gap-2 text-[#8b949e]">
                <Check className="h-3.5 w-3.5 text-green-400" />
                {entitlementLimit("brand.advisors_total") == null
                  ? "Asesores de marca ilimitados"
                  : `${entitlementLimit("brand.advisors_total")} asesores de marca`}
              </div>
              <div className="flex items-center gap-2 text-[#8b949e]">
                <Building2 className="h-3.5 w-3.5 text-green-400" />
                {entitlementLimit("brands.total") == null
                  ? "Marcas ilimitadas"
                  : `${entitlementLimit("brands.total")} marcas`}
              </div>
              <div className="flex items-center gap-2 text-[#8b949e]">
                <Radio className="h-3.5 w-3.5 text-green-400" />
                {entitlementLimit("channels.active") == null
                  ? "Canales ilimitados"
                  : `${entitlementLimit("channels.active")} canales activos`}
              </div>
              <div className="flex items-center gap-2 text-[#8b949e]">
                <Check className="h-3.5 w-3.5 text-green-400" />
                {currentPlan.max_contacts === -1
                  ? "Contactos ilimitados"
                  : `${currentPlan.max_contacts.toLocaleString()} contactos`}
              </div>
              <div className="flex items-center gap-2 text-[#8b949e]">
                <Check className="h-3.5 w-3.5 text-green-400" />
                {currentPlan.max_broadcasts_per_month} broadcasts/mes
              </div>
              <div className="flex items-center gap-2 text-[#8b949e]">
                <Check className="h-3.5 w-3.5 text-green-400" />
                {currentPlan.max_chatbot_flows} flujos de chatbot
              </div>
              {currentPlan.ai_enabled && (
                <div className="flex items-center gap-2 text-[#8b949e]">
                  <Check className="h-3.5 w-3.5 text-green-400" />
                  IA habilitada
                </div>
              )}
            </div>
          )}

          {isSuperAdmin && (
            <p className="mt-4 rounded-md border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-xs text-blue-200">
              Esta cuenta es el propietario de la plataforma y no requiere pagar una suscripción.
            </p>
          )}

          {!isSuperAdmin && pendingActivation && (
            <p className="mt-4 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
              Tu cuenta no está activa. Debes suscribirte a un plan y completar el pago para habilitar marcas, canales, contactos y equipo.
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Link
            href="/clients"
            className="rounded-lg border border-[#2d333b] bg-[#161b22] p-4 transition-colors hover:border-blue-500/50 hover:bg-[#1e2536]"
          >
            <Building2 className="h-5 w-5 text-blue-400 mb-2" />
            <p className="text-sm font-semibold text-white">Crear y gestionar marcas</p>
            <p className="mt-1 text-xs text-[#8b949e]">Cada marca tiene sus canales y sus leads separados.</p>
          </Link>
          <Link
            href="/settings/channels"
            className="rounded-lg border border-[#2d333b] bg-[#161b22] p-4 transition-colors hover:border-green-500/50 hover:bg-[#1e2536]"
          >
            <Radio className="h-5 w-5 text-green-400 mb-2" />
            <p className="text-sm font-semibold text-white">Conectar canales</p>
            <p className="mt-1 text-xs text-[#8b949e]">Selecciona la marca propietaria antes de conectar.</p>
          </Link>
          <Link
            href="/settings/agents"
            className="rounded-lg border border-[#2d333b] bg-[#161b22] p-4 transition-colors hover:border-amber-500/50 hover:bg-[#1e2536]"
          >
            <Building2 className="h-5 w-5 text-amber-400 mb-2" />
            <p className="text-sm font-semibold text-white">Asignar asesores</p>
            <p className="mt-1 text-xs text-[#8b949e]">Diferencia usuarios de agencia y asesores por marca.</p>
          </Link>
        </div>

        {/* Usage Stats */}
        <div className="bg-[#1a1f2e] border border-[#2d333b] rounded-lg p-5">
          <h2 className="text-sm font-semibold text-white mb-4 flex items-center gap-2">
            <CreditCard className="h-4 w-4 text-[#8b949e]" />
            Uso actual
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <ProgressBar
              current={usage.agents}
              max={isSuperAdmin ? null : currentPlan ? currentPlan.max_agents : 0}
              label="Usuarios de agencia"
            />
            <ProgressBar
              current={usage.advisors}
              max={isSuperAdmin ? null : currentPlan ? entitlementLimit("brand.advisors_total") : 0}
              label="Asesores de marca"
            />
            <ProgressBar
              current={usage.brands}
              max={isSuperAdmin ? null : currentPlan ? entitlementLimit("brands.total") : 0}
              label="Marcas"
            />
            <ProgressBar
              current={usage.channels}
              max={isSuperAdmin ? null : currentPlan ? entitlementLimit("channels.active") : 0}
              label="Canales activos"
            />
            <ProgressBar
              current={usage.contacts}
              max={isSuperAdmin ? null : currentPlan ? currentPlan.max_contacts : 0}
              label="Contactos"
            />
            <ProgressBar
              current={usage.broadcasts}
              max={isSuperAdmin ? null : currentPlan?.max_broadcasts_per_month ?? 0}
              label="Broadcasts este mes"
            />
            <ProgressBar
              current={usage.flows}
              max={isSuperAdmin ? null : currentPlan?.max_chatbot_flows ?? 0}
              label="Flujos de chatbot"
            />
          </div>
        </div>

        {/* Subscription info */}
        {subscription && (
          <div className="bg-[#1a1f2e] border border-[#2d333b] rounded-lg p-5">
            <h2 className="text-sm font-semibold text-white mb-4 flex items-center gap-2">
              <Calendar className="h-4 w-4 text-[#8b949e]" />
              Suscripcion
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div>
                <span className="text-[#8b949e]">Estado</span>
                <p className="text-white font-medium mt-1 capitalize">{subscription.status === "active" ? "Activa" : subscription.status === "trial" ? "Trial" : subscription.status === "past_due" ? "Vencida" : subscription.status}</p>
              </div>
              <div>
                <span className="text-[#8b949e]">Periodo actual</span>
                <p className="text-white font-medium mt-1">
                  {subscription.current_period_start
                    ? `${new Date(subscription.current_period_start).toLocaleDateString("es-CO")} - ${new Date(subscription.current_period_end!).toLocaleDateString("es-CO")}`
                    : "—"}
                </p>
              </div>
              <div>
                <span className="text-[#8b949e]">Ultimo pago</span>
                <p className="text-white font-medium mt-1">
                  {subscription.last_payment_at
                    ? `$${(subscription.last_payment_amount ?? 0).toLocaleString("es-CO")} - ${new Date(subscription.last_payment_at).toLocaleDateString("es-CO")}`
                    : "Sin pagos"}
                </p>
              </div>
              <div>
                <span className="text-[#8b949e]">Metodo de pago</span>
                <p className="text-white font-medium mt-1 capitalize">{subscription.payment_method || "—"}</p>
              </div>
            </div>
          </div>
        )}

        {/* Available Plans */}
        {!isSuperAdmin && <div id="planes-disponibles" className="scroll-mt-6">
          <h2 className="text-sm font-semibold text-white mb-3">
            {reactivationPlanId ? "Reactivar o cambiar plan" : "Cambiar plan"}
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {plans.map((plan) => {
              const isCurrent = currentPlan?.id === plan.id;
              const isReactivationPlan = reactivationPlanId === plan.id;
              const advisorLimit = plan.entitlements?.find(
                (item) => item.feature_code === "brand.advisors_total"
              )?.limit_value;
              const activePrices = (plan.prices || []).filter(
                (item) =>
                  item.is_active &&
                  item.billing_interval === "month" &&
                  enabledGateways.includes(item.provider as PaymentGatewayCode)
              );
              const price = activePrices[0];
              const displayAmount = price
                ? Number(price.amount_minor) / 100
                : plan.price_monthly === 0
                  ? 0
                  : null;
              return (
                <div
                  key={plan.id}
                  className={`bg-[#1a1f2e] border rounded-lg p-5 flex flex-col ${
                    isCurrent || isReactivationPlan
                      ? "border-blue-500/50 ring-1 ring-blue-500/20"
                      : "border-[#2d333b] hover:border-[#3d444d]"
                  } transition-all`}
                >
                  <h3 className="text-base font-bold text-white mb-1 capitalize">{plan.name}</h3>
                  <p className="text-2xl font-bold text-white mb-4">
                    {displayAmount === 0 ? (
                      "Gratis"
                    ) : displayAmount === null ? (
                      "No disponible"
                    ) : (
                      <>
                        ${displayAmount.toLocaleString("es-CO")}{" "}
                        <span className="text-xs font-normal text-[#8b949e]">
                          {price?.currency}
                        </span>
                        <span className="text-sm font-normal text-[#8b949e]">/mes</span>
                      </>
                    )}
                  </p>
                  <div className="space-y-2 text-xs text-[#8b949e] flex-1 mb-4">
                    <div className="flex items-center gap-2">
                      <Check className="h-3.5 w-3.5 text-green-400 shrink-0" />
                      {plan.max_agents === -1 ? "Usuarios de agencia ilimitados" : `${plan.max_agents} usuarios de agencia`}
                    </div>
                    <div className="flex items-center gap-2">
                      <Check className="h-3.5 w-3.5 text-green-400 shrink-0" />
                      {advisorLimit == null
                        ? "Asesores de marca ilimitados"
                        : `${advisorLimit} asesores de marca`}
                    </div>
                    <div className="flex items-center gap-2">
                      <Check className="h-3.5 w-3.5 text-green-400 shrink-0" />
                      {plan.max_contacts === -1 ? "Contactos ilimitados" : `${plan.max_contacts.toLocaleString()} contactos`}
                    </div>
                    <div className="flex items-center gap-2">
                      <Check className="h-3.5 w-3.5 text-green-400 shrink-0" />
                      {plan.max_broadcasts_per_month === -1 ? "Broadcasts ilimitados" : `${plan.max_broadcasts_per_month} broadcasts/mes`}
                    </div>
                    <div className="flex items-center gap-2">
                      <Check className="h-3.5 w-3.5 text-green-400 shrink-0" />
                      {plan.max_chatbot_flows === -1 ? "Flujos ilimitados" : `${plan.max_chatbot_flows} flujos`}
                    </div>
                    {plan.ai_enabled && (
                      <div className="flex items-center gap-2">
                        <Check className="h-3.5 w-3.5 text-green-400 shrink-0" />
                        IA habilitada
                      </div>
                    )}
                  </div>
                  {displayAmount === 0 ? (
                    <span className="w-full text-center py-2 text-xs rounded-md bg-[#1e2433] text-[#8b949e]">
                      Gratis
                    </span>
                  ) : activePrices.length === 0 ? (
                    <span className="w-full text-center py-2 text-xs rounded-md bg-[#1e2433] text-[#8b949e]">
                      Precio no configurado
                    </span>
                  ) : (
                    <div className="space-y-2">
                      {activePrices.map((gatewayPrice) => (
                        <PaymentCheckout
                          key={gatewayPrice.id}
                          planId={plan.id}
                          amount={Number(gatewayPrice.amount_minor) / 100}
                          currency={gatewayPrice.currency}
                          gateway={gatewayPrice.provider as PaymentGatewayCode}
                          currentPlanId={currentPlan?.id}
                          reactivationPlanId={reactivationPlanId}
                        />
                      ))}
                      {/* D-5: una bajada de plan no recorta nada al instante. */}
                      {classifyPlanChange({
                        currentAmountMinor: currentAmountMinor
                          ? Number(currentAmountMinor)
                          : null,
                        targetAmountMinor: Number(price.amount_minor),
                        isCurrentPlan: isCurrent,
                      }) === "downgrade" && (
                        <p
                          className="rounded-md border border-blue-500/30 bg-blue-500/10 px-2.5 py-2 text-[11px] leading-snug text-blue-200"
                          data-testid={`downgrade-notice-${plan.id}`}
                        >
                          Al ser un plan de menor precio, el cambio se aplicará
                          al terminar tu periodo actual. Conservas tu plan y tus
                          límites hasta esa fecha.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>}

        {/* Payment history */}
        {payments.length > 0 && (
          <div className="bg-[#1a1f2e] border border-[#2d333b] rounded-lg">
            <div className="px-5 py-4 border-b border-[#2d333b]">
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <Receipt className="h-4 w-4 text-[#8b949e]" />
                Historial de Pagos
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[#2d333b] text-[#8b949e] text-xs">
                    <th className="text-left px-5 py-2.5 font-medium">Fecha</th>
                    <th className="text-left px-5 py-2.5 font-medium">Monto</th>
                    <th className="text-left px-5 py-2.5 font-medium">Estado</th>
                    <th className="text-left px-5 py-2.5 font-medium">Metodo</th>
                    <th className="text-left px-5 py-2.5 font-medium">Ref.</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id} className="border-b border-[#2d333b]/50">
                      <td className="px-5 py-2.5 text-[#8b949e]">{new Date(p.created_at).toLocaleDateString("es-CO")}</td>
                      <td className="px-5 py-2.5 text-white">${Number(p.amount).toLocaleString("es-CO")} {p.currency}</td>
                      <td className="px-5 py-2.5">
                        <span className={`inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-full border ${
                          p.status === "approved" ? "bg-green-500/10 text-green-400 border-green-500/20"
                          : p.status === "pending" ? "bg-yellow-500/10 text-yellow-400 border-yellow-500/20"
                          : "bg-red-500/10 text-red-400 border-red-500/20"
                        }`}>
                          {p.status === "approved" ? "Aprobado" : p.status === "pending" ? "Pendiente" : p.status === "rejected" ? "Rechazado" : "Fallido"}
                        </span>
                      </td>
                      <td className="px-5 py-2.5 text-[#8b949e] capitalize">{p.payment_method || "—"}</td>
                      <td className="px-5 py-2.5 text-[#8b949e] font-mono text-xs">{p.epayco_ref || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
