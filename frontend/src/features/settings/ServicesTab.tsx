/** Live backend & model health tab inside SettingsDialog. */

import { Badge } from "../../shared/ui/Badge";
import { Button } from "../../shared/ui/Button";
import { IconRefresh } from "../../shared/ui/icons";
import type { HealthSnapshot } from "../../types/system";

type ProbeStatus = "green" | "amber" | "red";

type ProbeRow = {
  id: string;
  label: string;
  status: ProbeStatus;
  hint: string | null;
};

const PROBE_META: Record<ProbeStatus, { tone: "ok" | "warn" | "danger"; label: string }> = {
  green: { tone: "ok", label: "Готово" },
  amber: { tone: "warn", label: "Проверка" },
  red: { tone: "danger", label: "Нет связи" },
};

function componentProbe(
  id: string,
  label: string,
  value: string | undefined,
  health: HealthSnapshot | null,
  healthError: boolean,
  healthChecking: boolean,
  missingHint: string,
): ProbeRow {
  if (healthChecking && !health) return { id, label, status: "amber", hint: "Проверяю…" };
  if (healthError) return { id, label, status: "red", hint: "Нет ответа от /api/health" };
  if (!health) return { id, label, status: "amber", hint: "Проверяю…" };
  if (value === "ok") return { id, label, status: "green", hint: null };
  return {
    id,
    label,
    status: "red",
    hint: value ? `${missingHint} (${value})` : missingHint,
  };
}

function buildHealthProbes(
  health: HealthSnapshot | null,
  healthError: boolean,
  healthChecking: boolean,
  isAdmin: boolean,
): ProbeRow[] {
  const dbProbe = componentProbe("db", "База данных PostgreSQL", health?.db, health, healthError, healthChecking, "Нет соединения с БД");
  const graphProbe = componentProbe("graph", "Граф агента", health?.graph, health, healthError, healthChecking, "Не готов");
  const checkpointerProbe = componentProbe("checkpointer", "Чекпоинтер", health?.checkpointer, health, healthError, healthChecking, "Не готов");
  const modelProbe = componentProbe("model", "Модель LLM", health?.model, health, healthError, healthChecking, "Недоступна");
  const allSubChecks = [dbProbe, graphProbe, checkpointerProbe, modelProbe];
  const visibleSubChecks = isAdmin ? allSubChecks : [dbProbe, modelProbe];
  const anySubRed = allSubChecks.some((row) => row.status === "red");
  const apiStatus: ProbeStatus =
    healthChecking && !health
      ? "amber"
      : healthError
        ? "red"
        : health === null
          ? "amber"
          : health.ok === false || anySubRed
            ? "red"
            : "green";
  const apiHint =
    apiStatus === "green"
      ? null
      : healthError
        ? "Сервер недоступен"
        : health !== null && (health.ok === false || anySubRed)
          ? "Часть сервисов недоступна"
          : "Проверяю…";

  return [{ id: "api", label: "API сервер", status: apiStatus, hint: apiHint }, ...visibleSubChecks];
}

type ServicesTabProps = {
  health: HealthSnapshot | null;
  healthError: boolean;
  healthChecking: boolean;
  isAdmin: boolean;
  onRefresh: () => void;
};

export function ServicesTab({
  health,
  healthError,
  healthChecking,
  isAdmin,
  onRefresh,
}: ServicesTabProps) {
  const probes = buildHealthProbes(health, healthError, healthChecking, isAdmin);

  return (
    <div className="admin-stack">
      <div className="settings-health-head">
        <span className="admin-note">Проверка подключения к сервисам</span>
        <Button variant="secondary" size="sm" onClick={onRefresh} disabled={healthChecking}>
          <IconRefresh size={14} />
          <span>{healthChecking ? "Проверяю…" : "Обновить"}</span>
        </Button>
      </div>
      <ul className="desk-health-list settings-services-card">
        {probes.map((probe) => (
          <li key={probe.id} className="desk-health-row">
            <span className={`desk-health-dot is-${probe.status}`} aria-hidden="true" />
            <span className="desk-health-label">{probe.label}</span>
            <Badge tone={PROBE_META[probe.status].tone} dot>
              {PROBE_META[probe.status].label}
            </Badge>
            {probe.hint ? <span className="desk-health-hint">{probe.hint}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
