import type { PilotCampaignReply, PilotLoteRow, PilotTouch } from '../services/pilot';
import { touchDay } from './lotes';

// Agregações do Dashboard da campanha. Tudo conta pessoas do lote (contatos com
// cadência), nunca conversas: cada lead tem uma conversa por canal, e contar
// conversas inflava os números (104 "abordados" para 75 leads).

export type Situacao = 'reuniao' | 'conversando' | 'em_cadencia' | 'concluiu' | 'saiu';

export const SITUACAO_ORDER: Situacao[] = ['reuniao', 'conversando', 'em_cadencia', 'concluiu', 'saiu'];

export const SITUACAO_LABEL: Record<Situacao, string> = {
  reuniao: 'Reunião marcada',
  conversando: 'Respondeu, em conversa',
  em_cadencia: 'Em cadência',
  concluiu: 'Concluiu sem resposta',
  saiu: 'Saiu da lista',
};

// Estado de cada lead em um toque, para o card da cadência. Os motivos ficam separados para
// o painel não fazer parecer falha o que é decisão ou limite do dado:
// - 'reprogramado': o toque mudou de data e sai depois de um toque seguinte que já foi
//   enviado (ex.: WhatsApp do D3 do lote 2, reprogramado para 03/12 depois do D7).
// - 'sem_template': o lead estava apto ao toque de WhatsApp, mas o worker pulou porque o
//   template Meta daquele passo não estava configurado (ex.: o D9 do lote 1).
// - 'sem_celular': o lead não tem celular cadastrado, então não há WhatsApp para mandar.
// - 'saiu': o toque foi cancelado porque o lead saiu da cadência (respondeu, pediu para
//   sair ou o e-mail voltou).
// - 'pulado': os demais casos (ex.: o WhatsApp 2 não sai se o 1 não foi entregue).
export type CadenceBucket =
  | 'entregue' | 'aguardando' | 'barrado' | 'pendente' | 'reprogramado'
  | 'sem_template' | 'sem_celular' | 'saiu' | 'pulado';

export const BUCKET_ORDER: CadenceBucket[] = [
  'entregue', 'aguardando', 'barrado', 'pendente', 'reprogramado', 'sem_template', 'sem_celular', 'saiu', 'pulado',
];

export const BUCKET_LABEL: Record<CadenceBucket, string> = {
  entregue: 'Entregue',
  aguardando: 'Enviado, sem confirmação',
  barrado: 'Barrado ou e-mail inválido',
  pendente: 'Agendado',
  reprogramado: 'Reprogramado',
  sem_template: 'Apto a receber',
  sem_celular: 'Sem celular',
  saiu: 'Saiu da cadência',
  pulado: 'Pulado',
};

const emptyBuckets = (): Record<CadenceBucket, string[]> => ({
  entregue: [], aguardando: [], barrado: [], pendente: [], reprogramado: [],
  sem_template: [], sem_celular: [], saiu: [], pulado: [],
});

// Motivos gravados pelo cadence-worker: "whatsapp não configurado (template Meta pendente)"
// quando falta o template do passo e "sem telefone" quando o lead não tem celular.
const MISSING_TEMPLATE = /template meta pendente/i;
const NO_PHONE = /sem telefone/i;

// O dia de cada toque (D0, D3...) depende da sequência que o lote seguiu: ver ./lotes.
export { touchDay };

const TZ = 'America/Sao_Paulo';
const NEGATIVE = new Set(['negativa', 'descadastro']);
const NO_REPLY = 'Sem resposta (fim da cadência)';

export const fmtDay = (iso: string): string =>
  new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: TZ });

const dayKey = (date: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(date);

export function bucketOf(touch: PilotTouch): CadenceBucket {
  switch (touch.state) {
    case 'entregue':
    case 'lido':
      return 'entregue';
    // E-mail não tem recibo de entrega: enviado sem bounce conta como entregue.
    case 'enviado':
      return touch.canal === 'E-mail' ? 'entregue' : 'aguardando';
    case 'barrado':
    case 'bounce':
      return 'barrado';
    case 'pendente':
      return 'pendente';
    case 'reprogramado':
      return 'reprogramado';
    case 'cancelado':
      return 'saiu';
    case 'pulado':
      if (touch.detail && MISSING_TEMPLATE.test(touch.detail)) return 'sem_template';
      if (touch.detail && NO_PHONE.test(touch.detail)) return 'sem_celular';
      return 'pulado';
    default:
      return 'pulado';
  }
}

const DISPATCHED = new Set<PilotTouch['state']>(['enviado', 'entregue', 'lido', 'barrado', 'bounce']);

/**
 * Marca como 'reprogramado' o toque pendente que vai sair depois de um toque seguinte já
 * enviado (a cadência andou e esse toque ganhou data nova). Recebe os toques de um lead.
 */
export function markRescheduled(touches: PilotTouch[]): PilotTouch[] {
  return touches.map((t): PilotTouch => {
    if (t.state !== 'pendente') return t;
    const laterSent = touches.some((o) => o.step > t.step && DISPATCHED.has(o.state));
    return laterSent ? { ...t, state: 'reprogramado' } : t;
  });
}

const isScheduled = (t: PilotTouch): boolean => t.state === 'pendente' || t.state === 'reprogramado';

export interface LeadView {
  row: PilotLoteRow;
  situacao: Situacao;
  detalhe: string;
}

export function situacaoOf(row: PilotLoteRow): Pick<LeadView, 'situacao' | 'detalhe'> {
  if (row.reuniao) {
    return { situacao: 'reuniao', detalhe: `Reunião ${row.reuniao}${row.qualificada ? ' · qualificada' : ''}` };
  }
  const type = row.replyType ?? row.replyTypeSuggested;
  const manualLoss = row.lossReason && row.lossReason !== NO_REPLY ? row.lossReason : null;
  if (row.optOut || row.bounced || (type && NEGATIVE.has(type)) || manualLoss) {
    const motivo = manualLoss
      ?? row.optOutReason
      ?? (row.bounced ? 'E-mail inválido (bounce)' : row.optOut ? 'Pediu para sair da lista' : 'Resposta negativa');
    return { situacao: 'saiu', detalhe: motivo };
  }
  if (row.respondeu) {
    const canal = row.canalResposta === 'whatsapp' ? ' pelo WhatsApp' : row.canalResposta === 'email' ? ' por e-mail' : '';
    return { situacao: 'conversando', detalhe: `Respondeu${canal}${row.respondeuEm ? ` em ${fmtDay(row.respondeuEm)}` : ''}` };
  }
  const next = row.touches.find(isScheduled);
  if (next) {
    const quando = next.at ? ` em ${fmtDay(next.at)}` : '';
    const nota = next.state === 'reprogramado' ? ' (reprogramado)' : '';
    return {
      situacao: 'em_cadencia',
      detalhe: `Próximo: ${touchDay(next.step, row.loteInicio)} · ${next.canal}${quando}${nota}`,
    };
  }
  return { situacao: 'concluiu', detalhe: row.lossReason ?? 'Cadência concluída sem resposta' };
}

export const toViews = (rows: PilotLoteRow[]): LeadView[] => rows.map((row) => ({ row, ...situacaoOf(row) }));

export function groupBySituacao(views: LeadView[]): Record<Situacao, string[]> {
  const out: Record<Situacao, string[]> = { reuniao: [], conversando: [], em_cadencia: [], concluiu: [], saiu: [] };
  for (const v of views) out[v.situacao].push(v.row.contactId);
  return out;
}

export interface FunnelStage {
  key: string;
  label: string;
  ids: string[];
}

export function buildFunnel(rows: PilotLoteRow[]): FunnelStage[] {
  const ids = (pred: (r: PilotLoteRow) => boolean) => rows.filter(pred).map((r) => r.contactId);
  return [
    { key: 'lote', label: 'Leads no lote', ids: ids(() => true) },
    { key: 'email', label: 'Receberam e-mail', ids: ids((r) => r.touches.some((t) => t.canal === 'E-mail' && t.state === 'enviado')) },
    { key: 'whatsapp', label: 'Receberam WhatsApp', ids: ids((r) => r.touches.some((t) => t.canal === 'WhatsApp' && (t.state === 'entregue' || t.state === 'lido'))) },
    { key: 'respondeu', label: 'Responderam', ids: ids((r) => r.respondeu) },
    { key: 'autorizou', label: 'Autorizaram o contato', ids: ids((r) => r.autorizacao === 'sim') },
    { key: 'reuniao', label: 'Reunião marcada', ids: ids((r) => Boolean(r.reuniao)) },
    { key: 'qualificada', label: 'Reunião qualificada', ids: ids((r) => r.qualificada) },
  ];
}

export interface CadenceStepView {
  step: number;
  dia: string;
  canal: PilotTouch['canal'];
  total: number;
  buckets: Record<CadenceBucket, string[]>;
  lidos: number;
  /** Próximo envio do passo, agendado ou reprogramado (card "Próximo toque"). */
  proximo: string | null;
  /** Primeiro envio agendado na data original do passo. */
  agendado: string | null;
  /** Dias (DD/MM) para os quais o passo foi reprogramado, em ordem. */
  reprogramadoPara: string[];
}

export function buildCadence(rows: PilotLoteRow[]): CadenceStepView[] {
  const byStep = new Map<number, CadenceStepView>();
  const reprogramados = new Map<number, Set<string>>();
  for (const row of rows) {
    for (const touch of row.touches) {
      const dia = touchDay(touch.step, row.loteInicio);
      let view = byStep.get(touch.step);
      if (view && view.dia !== dia) view.dia = `Passo ${touch.step}`; // lotes com sequências diferentes
      if (!view) {
        view = {
          step: touch.step,
          dia,
          canal: touch.canal,
          total: 0,
          buckets: emptyBuckets(),
          lidos: 0,
          proximo: null,
          agendado: null,
          reprogramadoPara: [],
        };
        byStep.set(touch.step, view);
      }
      view.total += 1;
      view.buckets[bucketOf(touch)].push(row.contactId);
      if (touch.state === 'lido') view.lidos += 1;
      if (isScheduled(touch) && touch.at && (!view.proximo || touch.at < view.proximo)) view.proximo = touch.at;
      if (touch.state === 'pendente' && touch.at && (!view.agendado || touch.at < view.agendado)) view.agendado = touch.at;
      if (touch.state === 'reprogramado' && touch.at) {
        const dates = reprogramados.get(touch.step) ?? new Set<string>();
        dates.add(touch.at);
        reprogramados.set(touch.step, dates);
      }
    }
  }
  for (const view of byStep.values()) {
    const days = [...(reprogramados.get(view.step) ?? [])].sort().map(fmtDay);
    view.reprogramadoPara = [...new Set(days)];
  }
  return [...byStep.values()].sort((a, b) => a.step - b.step);
}

export interface ActivityDay {
  key: string;
  label: string;
  toquesEmail: number;
  toquesWhatsapp: number;
  respostasEmail: number;
  respostasWhatsapp: number;
}

export function buildActivity(
  rows: PilotLoteRow[],
  replies: PilotCampaignReply[],
  days: number,
  now: Date = new Date(),
): ActivityDay[] {
  const list: ActivityDay[] = [];
  const index = new Map<string, ActivityDay>();
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = new Date(now.getTime() - i * 86_400_000);
    const day: ActivityDay = {
      key: dayKey(date),
      label: fmtDay(date.toISOString()),
      toquesEmail: 0,
      toquesWhatsapp: 0,
      respostasEmail: 0,
      respostasWhatsapp: 0,
    };
    list.push(day);
    index.set(day.key, day);
  }
  for (const row of rows) {
    for (const touch of row.touches) {
      if (!touch.at || !DISPATCHED.has(touch.state)) continue;
      const day = index.get(dayKey(new Date(touch.at)));
      if (!day) continue;
      if (touch.canal === 'E-mail') day.toquesEmail += 1;
      else day.toquesWhatsapp += 1;
    }
  }
  for (const reply of replies) {
    const day = index.get(dayKey(new Date(reply.at)));
    if (!day) continue;
    if (reply.canal === 'E-mail') day.respostasEmail += 1;
    else day.respostasWhatsapp += 1;
  }
  return list;
}

export const pct = (part: number, total: number): string =>
  total > 0 ? `${((part / total) * 100).toFixed(1).replace('.', ',')}%` : '—';
