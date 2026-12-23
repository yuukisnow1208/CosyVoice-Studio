export type CosyChoiceId = 'base' | 'rl' | 'ov';

export interface CosyWeightEntry {
  id: string;
  label?: string;
  size_gb?: number;
}

export interface CosyChoiceOption {
  id: CosyChoiceId;
  label: string;
  sub: string;
  active: boolean;
  disabled: boolean;
  missing: boolean;
}

export interface CosyChoiceView {
  options: CosyChoiceOption[];
  familySub: string;
  available: boolean;
}

export interface CosyChoiceInput {
  models: CosyWeightEntry[];
  inferEngine: string;
  ovModelDir: string;
  healthModel?: string;
  familyActive: boolean;
  online: boolean;
  bootStateNote?: string;
  busy?: boolean;
}

export const COSY_WEIGHT_IDS: Record<'base' | 'rl', string> = {
  base: 'llm.pt',
  rl: 'llm.rl.pt',
};

export const COSY_OPTION_LABELS: Record<CosyChoiceId, string> = {
  base: 'Base 基础版',
  rl: 'RL（推荐）',
  ov: 'OV（OpenVINO）',
};

export function cosyModelChoiceView(input: CosyChoiceInput): CosyChoiceView {
  const byId = new Map(input.models.map((m) => [m.id, m]));
  const blocked = !input.online || !!input.bootStateNote || !!input.busy;
  const ovActive = input.familyActive && input.inferEngine.startsWith('ov');

  const weightOption = (id: 'base' | 'rl'): CosyChoiceOption => {
    const modelId = COSY_WEIGHT_IDS[id];
    const entry = byId.get(modelId);
    const size = Number(entry?.size_gb || 0);
    const ready = !!entry && size > 0;
    return {
      id,
      label: COSY_OPTION_LABELS[id],
      sub: ready ? `${size.toFixed(2)} GB · PyTorch 引擎` : '未检测到权重',
      active: input.familyActive && !ovActive && input.healthModel === modelId,
      disabled: blocked || !ready,
      missing: !ready,
    };
  };

  const base = weightOption('base');
  const rl = weightOption('rl');
  const ovReady = !!input.ovModelDir;
  const ov: CosyChoiceOption = {
    id: 'ov',
    label: COSY_OPTION_LABELS.ov,
    sub: ovReady ? '仅 OpenVINO 引擎 · 已安装' : '未安装 · 设置 → 下载管理',
    active: ovActive,
    disabled: blocked || !ovReady,
    missing: !ovReady,
  };
  const options = [base, rl, ov];
  const active = options.find((o) => o.active);
  let familySub: string;
  if (input.bootStateNote) {
    familySub = input.bootStateNote;
  } else if (active) {
    if (active.id === 'ov') {
      familySub = ovReady ? 'OV（OpenVINO） · 仅 OpenVINO' : 'OV（OpenVINO） · 未安装';
    } else {
      const entry = byId.get(COSY_WEIGHT_IDS[active.id]);
      const size = Number(entry?.size_gb || 0);
      familySub = size > 0
        ? `${active.label} · ${size.toFixed(2)} GB`
        : `${active.label} · 未检测到权重`;
    }
  } else {
    familySub = options.some((o) => !o.missing) ? 'Base / RL / OV' : '未检测到模型权重';
  }
  return { options, familySub, available: options.some((o) => !o.missing) };
}

export interface VariantChoiceEntry {
  id: string;
  label?: string;
}

export interface VariantChoiceOption {
  id: string;
  label: string;
  sub: string;
  active: boolean;
  disabled: boolean;
  missing: boolean;
}

export interface VariantFamilyChoiceView {
  options: VariantChoiceOption[];
  familySub: string;
  available: boolean;
}

export interface VariantFamilyChoiceInput {
  variants: VariantChoiceEntry[];
  activeVariant: string;
  familyActive: boolean;
  ready: boolean;
  stateNote?: string;
  online: boolean;
  bootStateNote?: string;
  busy?: boolean;
}

export function variantFamilyChoiceView(input: VariantFamilyChoiceInput): VariantFamilyChoiceView {
  const blocked = !input.online || !!input.bootStateNote || !!input.busy || !input.ready;
  const optionNote = input.stateNote || (input.ready ? '已安装' : '未安装');
  const options: VariantChoiceOption[] = input.variants.map((v) => ({
    id: v.id,
    label: v.label || v.id,
    sub: optionNote,
    active: input.familyActive && input.activeVariant === v.id,
    disabled: blocked,
    missing: !input.ready,
  }));
  const active = options.find((o) => o.active);
  let familySub: string;
  if (input.bootStateNote) {
    familySub = input.bootStateNote;
  } else if (!input.ready) {
    familySub = input.stateNote || '未安装';
  } else if (active) {
    familySub = input.stateNote ? `${active.label} · ${input.stateNote}` : active.label;
  } else {
    familySub = input.stateNote
      || input.variants.map((v) => v.label || v.id).join(' / ')
      || '未安装';
  }
  return { options, familySub, available: input.ready && options.length > 0 };
}
