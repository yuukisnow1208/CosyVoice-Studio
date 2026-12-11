// Task 5: cloud voice catalogs and language lists for the renderer.
//
// The two JSON files are generated once from pm/research/{volc,ali}-voices.json
// and trimmed to the CloudVoice fields. Everything here is plain data: no DOM,
// no Node, no imports at runtime besides the JSON itself.
import type { AliModel } from '../../electron/cloud/contract';
import volcVoicesJson from './volc-voices.json';
import aliVoicesJson from './ali-voices.json';

export interface CloudVoice {
  id: string;
  name: string;
  gender: 'female' | 'male' | '';
  langs: string[];
  category: string;
  desc: string;
  models?: AliModel[];
  instruct?: boolean;
  ssml?: boolean;
  langHints?: boolean;
}

// The JSON is generated from the typed research data; this single cast keeps
// the rest of the module fully typed (JSON imports infer `string`, not unions).
function asVoices(rows: unknown): CloudVoice[] {
  return rows as CloudVoice[];
}

export const VOLC_VOICES: CloudVoice[] = asVoices(volcVoicesJson);
export const ALI_VOICES: CloudVoice[] = asVoices(aliVoicesJson);

/** 团子 3.0: first Chinese female voice in the 通用场景 category. */
export const VOLC_DEFAULT_VOICE = 'multi_female_tuanzi_v3_uranus_bigtts';

/** One Chinese female, instruction-capable voice per Ali model. */
export const ALI_DEFAULT_VOICE: Record<AliModel, string> = {
  'qwen-audio-3.1-tts-plus': 'longanfengyue_v3.1',
  'qwen-audio-3.1-tts-flash': 'longanfengyue_v3.1',
  'qwen-audio-3.0-tts-plus': 'longanlingxin',
  'qwen-audio-3.0-tts-flash': 'longanfengyue',
};

export const ALI_MODELS: { id: AliModel; label: string; hint: string }[] = [
  {
    id: 'qwen-audio-3.1-tts-plus',
    label: '3.1 Plus · 高质量',
    hint: '音质最佳，适合内容创作、有声书与长文朗读。',
  },
  {
    id: 'qwen-audio-3.1-tts-flash',
    label: '3.1 Flash · 低延迟',
    hint: '响应最快，适合实时对话与角色互动。',
  },
  {
    id: 'qwen-audio-3.0-tts-plus',
    label: '3.0 Plus · 上一代高质量',
    hint: '上一代高质量模型，音色稳定，适合成品配音。',
  },
  {
    id: 'qwen-audio-3.0-tts-flash',
    label: '3.0 Flash · 上一代低延迟',
    hint: '上一代低延迟模型，计费更低，适合批量试听。',
  },
];

export const VOLC_CATEGORIES: string[] = [
  '通用场景',
  '客服场景',
  '教学场景',
  '有声阅读',
  '视频配音',
  '陪聊',
  '角色扮演',
  '趣味口音',
  '多语种预置音色',
];

export const VOLC_LANGUAGES: { code: string; label: string }[] = [
  { code: 'auto', label: '自动识别' },
  { code: 'zh', label: '中文' },
  { code: 'en', label: '英语' },
  { code: 'ja', label: '日语' },
  { code: 'ko', label: '韩语' },
  { code: 'yue', label: '粤语' },
  { code: 'zh-CN-x-beijing', label: '北京话' },
  { code: 'zh-CN-x-changsha', label: '长沙话' },
  { code: 'zh-CN-x-dongbei', label: '东北话' },
  { code: 'zh-CN-x-henan', label: '河南话' },
  { code: 'zh-CN-x-hubei', label: '湖北话' },
  { code: 'zh-CN-x-kejia', label: '客家话' },
  { code: 'zh-CN-x-minnan', label: '闽南话' },
  { code: 'zh-CN-x-nanchang', label: '南昌话' },
  { code: 'zh-CN-x-nanjing', label: '南京话' },
  { code: 'zh-CN-x-shaanxi', label: '陕西话' },
  { code: 'zh-CN-x-shandong', label: '山东话' },
  { code: 'zh-CN-x-shanghai', label: '上海话' },
  { code: 'zh-CN-x-sichuan', label: '四川话' },
  { code: 'zh-CN-x-taiwan', label: '台湾话' },
  { code: 'zh-CN-x-tangshan', label: '唐山话' },
  { code: 'zh-CN-x-tianjin', label: '天津话' },
  { code: 'af', label: '南非荷兰语' },
  { code: 'am', label: '阿姆哈拉语' },
  { code: 'ar', label: '阿拉伯语' },
  { code: 'as', label: '阿萨姆语' },
  { code: 'ast', label: '阿斯图里亚斯语' },
  { code: 'az', label: '阿塞拜疆语' },
  { code: 'be', label: '白俄罗斯语' },
  { code: 'bg', label: '保加利亚语' },
  { code: 'bn', label: '孟加拉语' },
  { code: 'bs', label: '波斯尼亚语' },
  { code: 'ca', label: '加泰罗尼亚语' },
  { code: 'ceb', label: '宿务语' },
  { code: 'ckb', label: '中库尔德语' },
  { code: 'cs', label: '捷克语' },
  { code: 'cy', label: '威尔士语' },
  { code: 'da', label: '丹麦语' },
  { code: 'de', label: '德语' },
  { code: 'el', label: '希腊语' },
  { code: 'en-GB', label: '英语（英国）' },
  { code: 'es', label: '西班牙语' },
  { code: 'es-MX', label: '西班牙语（墨西哥）' },
  { code: 'et', label: '爱沙尼亚语' },
  { code: 'fa', label: '波斯语' },
  { code: 'fi', label: '芬兰语' },
  { code: 'fil', label: '菲律宾语' },
  { code: 'fr', label: '法语' },
  { code: 'fuv', label: '尼日利亚富拉语' },
  { code: 'gl', label: '加利西亚语' },
  { code: 'gu', label: '古吉拉特语' },
  { code: 'ha', label: '豪萨语' },
  { code: 'he', label: '希伯来语' },
  { code: 'hi', label: '印地语' },
  { code: 'hr', label: '克罗地亚语' },
  { code: 'hu', label: '匈牙利语' },
  { code: 'hy', label: '亚美尼亚语' },
  { code: 'id', label: '印尼语' },
  { code: 'ig', label: '伊博语' },
  { code: 'is', label: '冰岛语' },
  { code: 'it', label: '意大利语' },
  { code: 'jv', label: '爪哇语' },
  { code: 'ka', label: '格鲁吉亚语' },
  { code: 'kam', label: '坎巴语' },
  { code: 'kea', label: '佛得角克里奥尔语' },
  { code: 'kk', label: '哈萨克语' },
  { code: 'km', label: '高棉语' },
  { code: 'kn', label: '卡纳达语' },
  { code: 'ky', label: '吉尔吉斯语' },
  { code: 'lb', label: '卢森堡语' },
  { code: 'lg', label: '卢干达语' },
  { code: 'ln', label: '林加拉语' },
  { code: 'lo', label: '老挝语' },
  { code: 'lt', label: '立陶宛语' },
  { code: 'luo', label: '卢奥语' },
  { code: 'lv', label: '拉脱维亚语' },
  { code: 'mi', label: '毛利语' },
  { code: 'mk', label: '马其顿语' },
  { code: 'ml', label: '马拉雅拉姆语' },
  { code: 'mn', label: '蒙古语' },
  { code: 'mr', label: '马拉地语' },
  { code: 'ms', label: '马来语' },
  { code: 'mt', label: '马耳他语' },
  { code: 'my', label: '缅甸语' },
  { code: 'ne', label: '尼泊尔语' },
  { code: 'nl', label: '荷兰语' },
  { code: 'no', label: '挪威语' },
  { code: 'nso', label: '北索托语' },
  { code: 'ny', label: '齐切瓦语' },
  { code: 'oc', label: '奥克语' },
  { code: 'ory', label: '奥里亚语' },
  { code: 'pa', label: '旁遮普语' },
  { code: 'pl', label: '波兰语' },
  { code: 'ps', label: '普什图语' },
  { code: 'pt', label: '葡萄牙语' },
  { code: 'pt-BR', label: '葡萄牙语（巴西）' },
  { code: 'ro', label: '罗马尼亚语' },
  { code: 'ru', label: '俄语' },
  { code: 'sd', label: '信德语' },
  { code: 'sk', label: '斯洛伐克语' },
  { code: 'sl', label: '斯洛文尼亚语' },
  { code: 'sn', label: '绍纳语' },
  { code: 'sq', label: '阿尔巴尼亚语' },
  { code: 'sr', label: '塞尔维亚语' },
  { code: 'sv', label: '瑞典语' },
  { code: 'sw', label: '斯瓦希里语' },
  { code: 'ta', label: '泰米尔语' },
  { code: 'te', label: '泰卢固语' },
  { code: 'tg', label: '塔吉克语' },
  { code: 'th', label: '泰语' },
  { code: 'tr', label: '土耳其语' },
  { code: 'uk', label: '乌克兰语' },
  { code: 'umb', label: '翁本杜语' },
  { code: 'ur', label: '乌尔都语' },
  { code: 'uz', label: '乌兹别克语' },
  { code: 'vi', label: '越南语' },
  { code: 'wo', label: '沃洛夫语' },
  { code: 'xh', label: '科萨语' },
  { code: 'yo', label: '约鲁巴语' },
  { code: 'zu', label: '祖鲁语' },
];

export const ALI_LANGUAGE_HINTS: { code: string; label: string }[] = [
  { code: '', label: '不指定' },
  { code: 'zh', label: '中文' },
  { code: 'en', label: '英语' },
  { code: 'fr', label: '法语' },
  { code: 'de', label: '德语' },
  { code: 'ja', label: '日语' },
  { code: 'ko', label: '韩语' },
  { code: 'ru', label: '俄语' },
  { code: 'pt', label: '葡萄牙语' },
  { code: 'th', label: '泰语' },
  { code: 'id', label: '印尼语' },
  { code: 'vi', label: '越南语' },
  { code: 'es', label: '西班牙语' },
  { code: 'it', label: '意大利语' },
  { code: 'ms', label: '马来语' },
  { code: 'fil', label: '菲律宾语' },
  { code: 'ar', label: '阿拉伯语' },
  { code: 'other', label: '其他语言' },
  { code: 'zh-yue', label: '广东话' },
  { code: 'zh-ne', label: '东北话' },
  { code: 'zh-gs', label: '甘肃话' },
  { code: 'zh-gz', label: '贵州话' },
  { code: 'zh-ha', label: '河南话' },
  { code: 'zh-he', label: '河北话' },
  { code: 'zh-hb', label: '湖北话' },
  { code: 'zh-hn', label: '湖南话' },
  { code: 'zh-nx', label: '宁夏话' },
  { code: 'zh-sx', label: '陕西话' },
  { code: 'zh-shan', label: '山西话' },
  { code: 'zh-sd', label: '山东话' },
  { code: 'zh-qd', label: '青岛话' },
  { code: 'zh-sc', label: '四川话' },
  { code: 'zh-cq', label: '重庆话' },
  { code: 'zh-yn', label: '云南话' },
  { code: 'zh-jx', label: '江西话' },
  { code: 'zh-zj', label: '浙江话' },
  { code: 'zh-nb', label: '宁波话' },
  { code: 'zh-sh', label: '上海话' },
];

/** Voices listed for one Qwen-Audio-TTS model. */
export function voicesForAli(model: AliModel): CloudVoice[] {
  return ALI_VOICES.filter((voice) => voice.models?.includes(model));
}

const LABELS = new Map<string, string>();
for (const { code, label } of VOLC_LANGUAGES) LABELS.set(code, label);
for (const { code, label } of ALI_LANGUAGE_HINTS) {
  if (!LABELS.has(code)) LABELS.set(code, label);
}

/** Chinese label for a language code; unknown codes are shown as-is. */
export function langLabel(code: string): string {
  return LABELS.get(code) ?? code;
}