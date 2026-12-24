// Task 5: cloud voice catalogs and language lists for the renderer.
//
// The two JSON files are generated once from pm/research/{volc,ali}-voices.json
// and trimmed to the CloudVoice fields. Everything here is plain data: no DOM,
// no Node, no imports at runtime besides the JSON itself.
import type { AliModel, MinimaxModel } from '../../electron/cloud/contract';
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
/** Qwen3-TTS-Flash official preset voices (offline catalog; not online-verified). */
export const QWEN3_VOICES: CloudVoice[] = [
  { id: 'Cherry', name: 'Cherry', gender: 'female', langs: ['zh', 'en'], category: 'Qwen3 预置音色', desc: '清亮自然的女声', models: ['qwen3-tts-flash'], instruct: false, ssml: false, langHints: true },
  { id: 'Serena', name: 'Serena', gender: 'female', langs: ['zh', 'en'], category: 'Qwen3 预置音色', desc: '温和亲切的女声', models: ['qwen3-tts-flash'], instruct: false, ssml: false, langHints: true },
  { id: 'Ethan', name: 'Ethan', gender: 'male', langs: ['zh', 'en'], category: 'Qwen3 预置音色', desc: '沉稳清晰的男声', models: ['qwen3-tts-flash'], instruct: false, ssml: false, langHints: true },
  { id: 'Chelsie', name: 'Chelsie', gender: 'female', langs: ['zh', 'en'], category: 'Qwen3 预置音色', desc: '活泼明亮的女声', models: ['qwen3-tts-flash'], instruct: false, ssml: false, langHints: true },
  { id: 'Momo', name: 'Momo', gender: 'female', langs: ['zh', 'en'], category: 'Qwen3 预置音色', desc: '甜美可爱的女声', models: ['qwen3-tts-flash'], instruct: false, ssml: false, langHints: true },
  { id: 'Vivian', name: 'Vivian', gender: 'female', langs: ['zh', 'en'], category: 'Qwen3 预置音色', desc: '知性从容的女声', models: ['qwen3-tts-flash'], instruct: false, ssml: false, langHints: true },
  { id: 'Moon', name: 'Moon', gender: 'female', langs: ['zh', 'en'], category: 'Qwen3 预置音色', desc: '柔和安静的女声', models: ['qwen3-tts-flash'], instruct: false, ssml: false, langHints: true },
  { id: 'Maia', name: 'Maia', gender: 'female', langs: ['zh', 'en'], category: 'Qwen3 预置音色', desc: '轻快自然的女声', models: ['qwen3-tts-flash'], instruct: false, ssml: false, langHints: true },
  { id: 'Kai', name: 'Kai', gender: 'male', langs: ['zh', 'en'], category: 'Qwen3 预置音色', desc: '年轻阳光的男声', models: ['qwen3-tts-flash'], instruct: false, ssml: false, langHints: true },
  { id: 'Nofish', name: 'Nofish', gender: 'male', langs: ['zh', 'en'], category: 'Qwen3 预置音色', desc: '随性自然的男声', models: ['qwen3-tts-flash'], instruct: false, ssml: false, langHints: true },
];

/** All Ali voices: bundled Qwen-Audio catalog plus Qwen3 presets. */
export const ALI_VOICES: CloudVoice[] = [...asVoices(aliVoicesJson), ...QWEN3_VOICES];
export const ALL_ALI_VOICES: CloudVoice[] = ALI_VOICES;

/** MiniMax preset T2A voices; ids are the public voice_id values. */
export const MINIMAX_VOICES: CloudVoice[] = [
  { id: 'female-shaonv', name: '少女', gender: 'female', langs: ['zh'], category: '通用场景', desc: '清亮少女音' },
  { id: 'female-yujie', name: '御姐', gender: 'female', langs: ['zh'], category: '通用场景', desc: '成熟从容的女声' },
  { id: 'female-chengshu', name: '成熟女性', gender: 'female', langs: ['zh'], category: '通用场景', desc: '沉稳知性的女声' },
  { id: 'female-tianmei', name: '甜美女性', gender: 'female', langs: ['zh'], category: '通用场景', desc: '甜美亲切的女声' },
  { id: 'male-qn-qingse', name: '青涩青年', gender: 'male', langs: ['zh'], category: '通用场景', desc: '青涩温和的男声' },
  { id: 'male-qn-jingying', name: '精英青年', gender: 'male', langs: ['zh'], category: '通用场景', desc: '干练清晰的男声' },
  { id: 'male-qn-badao', name: '霸道青年', gender: 'male', langs: ['zh'], category: '角色扮演', desc: '低沉稳重的男声' },
  { id: 'male-qn-daxuesheng', name: '青年大学生', gender: 'male', langs: ['zh'], category: '通用场景', desc: '年轻自然的男声' },
  { id: 'presenter_male', name: '男性主持人', gender: 'male', langs: ['zh'], category: '视频配音', desc: '播音主持风格' },
  { id: 'presenter_female', name: '女性主持人', gender: 'female', langs: ['zh'], category: '视频配音', desc: '播音主持风格' },
  { id: 'audiobook_male_1', name: '有声书男声', gender: 'male', langs: ['zh'], category: '有声阅读', desc: '适合长篇朗读' },
  { id: 'audiobook_female_1', name: '有声书女声', gender: 'female', langs: ['zh'], category: '有声阅读', desc: '适合长篇朗读' },
  { id: 'bingjiao_didi', name: '病娇弟弟', gender: 'male', langs: ['zh'], category: '角色扮演', desc: '角色扮演音色' },
  { id: 'junlang_nanyou', name: '俊朗男友', gender: 'male', langs: ['zh'], category: '角色扮演', desc: '角色扮演音色' },
  { id: 'chunzhen_xuedi', name: '纯真学弟', gender: 'male', langs: ['zh'], category: '角色扮演', desc: '角色扮演音色' },
  { id: 'lengdan_xiongzhang', name: '冷淡学长', gender: 'male', langs: ['zh'], category: '角色扮演', desc: '角色扮演音色' },
  { id: 'tianxin_xiaoling', name: '甜心小玲', gender: 'female', langs: ['zh'], category: '角色扮演', desc: '角色扮演音色' },
  { id: 'qiaopi_mengmei', name: '俏皮萌妹', gender: 'female', langs: ['zh'], category: '角色扮演', desc: '角色扮演音色' },
  { id: 'wumei_yujie', name: '妩媚御姐', gender: 'female', langs: ['zh'], category: '角色扮演', desc: '角色扮演音色' },
  { id: 'danya_xuejie', name: '淡雅学姐', gender: 'female', langs: ['zh'], category: '角色扮演', desc: '角色扮演音色' },
  { id: 'clever_boy', name: '聪明男孩', gender: 'male', langs: ['zh'], category: '角色扮演', desc: '童声角色' },
  { id: 'cute_boy', name: '可爱男孩', gender: 'male', langs: ['zh'], category: '角色扮演', desc: '童声角色' },
  { id: 'lovely_girl', name: '可爱女孩', gender: 'female', langs: ['zh'], category: '角色扮演', desc: '童声角色' },
  { id: 'cartoon_pig', name: '卡通猪小琪', gender: 'female', langs: ['zh'], category: '角色扮演', desc: '卡通角色' },
];

export const MINIMAX_DEFAULT_VOICE = 'female-shaonv';

export const MINIMAX_MODELS: { id: MinimaxModel; label: string; hint: string }[] = [
  {
    id: 'speech-02-hd',
    label: 'Speech 02 HD · 高质量',
    hint: '音质最好，适合成品配音与有声内容。',
  },
  {
    id: 'speech-02-turbo',
    label: 'Speech 02 Turbo · 低延迟',
    hint: '响应更快，适合试听与批量生成。',
  },
  {
    id: 'speech-2.8-hd',
    label: 'Speech 2.8 HD · 最新高质量',
    hint: '最新一代高质量模型，账号需已开通。',
  },
  {
    id: 'speech-2.8-turbo',
    label: 'Speech 2.8 Turbo · 最新低延迟',
    hint: '最新一代低延迟模型，账号需已开通。',
  },
];

export const MINIMAX_EMOTIONS: { value: string; label: string }[] = [
  { value: '', label: '自动' },
  { value: 'happy', label: '开心' },
  { value: 'sad', label: '伤心' },
  { value: 'angry', label: '生气' },
  { value: 'fearful', label: '恐惧' },
  { value: 'disgusted', label: '厌恶' },
  { value: 'surprised', label: '惊讶' },
  { value: 'calm', label: '平静' },
];

export const MINIMAX_LANGUAGE_BOOSTS: { value: string; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'Chinese', label: '中文' },
  { value: 'Chinese,Yue', label: '中文 + 粤语' },
  { value: 'English', label: '英语' },
  { value: 'Japanese', label: '日语' },
  { value: 'Korean', label: '韩语' },
  { value: 'Spanish', label: '西班牙语' },
  { value: 'French', label: '法语' },
  { value: 'German', label: '德语' },
  { value: 'Russian', label: '俄语' },
  { value: 'Portuguese', label: '葡萄牙语' },
  { value: 'Italian', label: '意大利语' },
  { value: 'Arabic', label: '阿拉伯语' },
  { value: 'Vietnamese', label: '越南语' },
  { value: 'Thai', label: '泰语' },
  { value: 'Indonesian', label: '印尼语' },
];

/** 团子 3.0: first Chinese female voice in the 通用场景 category. */
export const VOLC_DEFAULT_VOICE = 'multi_female_tuanzi_v3_uranus_bigtts';

/** One Chinese female, instruction-capable voice per Ali model. */
export const ALI_DEFAULT_VOICE: Record<AliModel, string> = {
  'qwen-audio-3.1-tts-plus': 'longanfengyue_v3.1',
  'qwen-audio-3.1-tts-flash': 'longanfengyue_v3.1',
  'qwen-audio-3.0-tts-plus': 'longanlingxin',
  'qwen-audio-3.0-tts-flash': 'longanfengyue',
  'qwen3-tts-flash': 'Cherry',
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
  {
    id: 'qwen3-tts-flash',
    label: 'Qwen3-TTS Flash · 新一代',
    hint: 'Qwen3-TTS 新一代语音合成模型，支持预置音色。',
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
  return ALL_ALI_VOICES.filter((voice) => voice.models?.includes(model));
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