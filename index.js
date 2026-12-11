const { app } = require('@azure/functions');
const { BlobServiceClient } = require('@azure/storage-blob');

/* =====================================================================
   App Settings المطلوبة (Azure Portal ← Function App ← Environment variables)
   ---------------------------------------------------------------------
   موجودة سابقاً : StorageConnectionString, OpenAIEndpoint, OpenAIApiKey,
                   OpenAIDeploymentName, VisionEndpoint, VisionApiKey,
                   SpeechEndpoint, SpeechApiKey, LanguageEndpoint, LanguageApiKey
   جديدة (Translator): TranslatorApiKey
                       TranslatorRegion      (مثال: eastasia أو global)
                       TranslatorEndpoint    (اختياري، الافتراضي https://api.cognitive.microsofttranslator.com)
   جديدة (AI Search) : SearchEndpoint        (مثال: https://xxxx.search.windows.net)
                       SearchApiKey          (Admin key لأنه يُستخدم أيضاً في بناء الفهرس)
                       SearchIndexName       (اختياري، الافتراضي medicines)
   ===================================================================== */

// ---------------------------------------------------------------------
// 1) قاعدة الأدوية من Blob (كاش 10 دقائق) — تبقى احتياطاً لو AI Search غير مفعّل
// ---------------------------------------------------------------------
let _medsCache = null;
let _medsCacheTime = 0;
async function getMedicines() {
    if (_medsCache && Date.now() - _medsCacheTime < 10 * 60 * 1000) return _medsCache;
    const connStr = process.env.StorageConnectionString;
    const blobServiceClient = BlobServiceClient.fromConnectionString(connStr);
    const containerClient = blobServiceClient.getContainerClient('data');
    const blockBlobClient = containerClient.getBlockBlobClient('medicines.json');
    const downloadResponse = await blockBlobClient.download(0);
    const downloaded = await streamToBuffer(downloadResponse.readableStreamBody);
    _medsCache = JSON.parse(downloaded.toString());
    _medsCacheTime = Date.now();
    return _medsCache;
}

async function streamToBuffer(readableStream) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        readableStream.on('data', (data) => chunks.push(data instanceof Buffer ? data : Buffer.from(data)));
        readableStream.on('end', () => resolve(Buffer.concat(chunks)));
        readableStream.on('error', reject);
    });
}

// ---------------------------------------------------------------------
// 2) Azure AI Search
// ---------------------------------------------------------------------
const SEARCH_API = '2023-11-01';
const searchEnabled = () => !!(process.env.SearchEndpoint && process.env.SearchApiKey);
const searchBase = () => process.env.SearchEndpoint.replace(/\/$/, '');
const searchIndex = () => process.env.SearchIndexName || 'medicines';
const searchHeaders = () => ({ 'Content-Type': 'application/json', 'api-key': process.env.SearchApiKey });

// يحوّل كلمات المستخدم إلى استعلام بادئة آمن: "pana ibu" → "pana* ibu*"
function toSearchQuery(words) {
    const terms = words
        .map(w => w.replace(/[^\p{L}\p{N}]/gu, ''))
        .filter(w => w.length > 1);
    return terms.length ? terms.map(w => w + '*').join(' ') : '*';
}

// mode: 'all' (كل الكلمات لازم تتطابق — للبحث) أو 'any' (أي كلمة — لمطابقة نصوص طويلة)
async function searchMedsAI(words, top = 50, mode = 'all') {
    const res = await fetch(`${searchBase()}/indexes/${searchIndex()}/docs/search?api-version=${SEARCH_API}`, {
        method: 'POST',
        headers: searchHeaders(),
        body: JSON.stringify({
            search: toSearchQuery(words),
            searchMode: mode,
            searchFields: 'name,active,company,warehouse_en',
            select: 'raw',
            top
        })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('AI Search: ' + (data.error?.message || 'HTTP ' + res.status));
    return (data.value || []).map(d => { try { return JSON.parse(d.raw); } catch { return null; } }).filter(Boolean);
}

function blobFilter(meds, query) {
    return meds.filter(m =>
        (m.name && m.name.toLowerCase().includes(query)) ||
        (m.active && m.active.toLowerCase().includes(query)) ||
        (m.company && m.company.toLowerCase().includes(query)) ||
        (m.warehouse_en && m.warehouse_en.toLowerCase().includes(query))
    );
}

// بحث موحّد: AI Search أولاً، وإذا فشل أو رجع صفر نتائج نرجع لـ Blob
async function findMeds(query, top = 50) {
    if (searchEnabled()) {
        try {
            const hits = await searchMedsAI(query.split(/\s+/).filter(Boolean), top, 'all');
            if (hits.length) return { results: hits, source: 'ai-search' };
        } catch (e) { /* نكمل على Blob */ }
    }
    const meds = await getMedicines();
    return { results: blobFilter(meds, query).slice(0, top), source: 'blob' };
}

// مطابقة أدوية من نص حر (رسالة مستخدم / نص OCR) لإعطائها كسياق للنموذج
async function matchMedsFromText(text, minLen, limit = 5) {
    const words = [...new Set(text.toLowerCase().split(/\s+/).filter(w => w.length > minLen))].slice(0, 40);
    if (!words.length) return [];
    if (searchEnabled()) {
        try {
            const hits = await searchMedsAI(words, limit, 'any');
            if (hits.length) return hits;
        } catch (e) { /* نكمل على Blob */ }
    }
    const meds = await getMedicines();
    return meds.filter(m =>
        (m.name && words.some(w => m.name.toLowerCase().includes(w))) ||
        (m.active && words.some(w => m.active.toLowerCase().includes(w)))
    ).slice(0, limit);
}

// ---------------------------------------------------------------------
// 3) Azure OpenAI
// ---------------------------------------------------------------------
// اسم الـ Deployment في Azure OpenAI.
// الافتراضي "gpt-4o-mini"؛ وإذا عندك Deployment باسم مختلف ضعه في OpenAIDeploymentName.
const openAIDeployment = () => process.env.OpenAIDeploymentName || "gpt-4o-mini";

async function askOpenAI(systemPrompt, userMessage) {
    const endpoint = process.env.OpenAIEndpoint.replace(/\/$/, "");
    const apiKey = process.env.OpenAIApiKey;
    const deployment = openAIDeployment();
    const url = `${endpoint}/openai/deployments/${deployment}/chat/completions?api-version=2024-08-01-preview`;

    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
        body: JSON.stringify({
            messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: userMessage }
            ],
            temperature: 0.2,
            max_tokens: 1200
        })
    });
    const data = await res.json().catch(() => ({}));
    const reply = data.choices?.[0]?.message?.content;
    if (!reply) {
        const detail = data.error?.message || data.error?.code || ('HTTP ' + res.status);
        throw new Error('OpenAI: ' + detail + ' [deployment=' + deployment + ']');
    }
    return reply;
}

// ---------------------------------------------------------------------
// 4) Azure Translator
// ---------------------------------------------------------------------
async function translateText(text, to = 'ar', from) {
    const key = process.env.TranslatorApiKey;
    if (!key) throw new Error('Translator is not configured (TranslatorApiKey missing)');
    const base = (process.env.TranslatorEndpoint || 'https://api.cognitive.microsofttranslator.com').replace(/\/$/, '');
    // endpoint الـ cognitiveservices.azure.com يحتاج المسار الكامل، والـ global يستخدم /translate
    const path = base.includes('cognitiveservices.azure.com') ? '/translator/text/v3.0/translate' : '/translate';
    const qs = `api-version=3.0&to=${encodeURIComponent(to)}` + (from ? `&from=${encodeURIComponent(from)}` : '');

    const headers = { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': 'application/json' };
    if (process.env.TranslatorRegion) headers['Ocp-Apim-Subscription-Region'] = process.env.TranslatorRegion;

    const res = await fetch(`${base}${path}?${qs}`, {
        method: 'POST',
        headers,
        body: JSON.stringify([{ Text: text }])
    });
    const data = await res.json().catch(() => ({}));
    const item = Array.isArray(data) ? data[0] : null;
    if (!res.ok || !item?.translations?.[0]?.text) {
        throw new Error('Translator: ' + (data.error?.message || 'HTTP ' + res.status));
    }
    return { translation: item.translations[0].text, detectedLanguage: item.detectedLanguage?.language || from || null };
}

// ---------------------------------------------------------------------
// أدوات مساعدة
// ---------------------------------------------------------------------
const langNote = (lang) => lang === 'en' ? '\n\nAnswer in clear English.' : '';

// الخدمات التي لا تعمل بدون معرفة المرض/التشخيص
const NEEDS_CONDITION_MSG = {
    ar: 'قبل ما أكمل، اكتب مرضك أو تشخيصك (مثال: سكري نوع 2، ضغط، حمل، قصور كلى…) وأي حساسية دوائية. هذا يخلي الفحص أدق وأكثر أماناً.',
    en: 'Before I continue, please write your illness or diagnosis (e.g. type 2 diabetes, hypertension, pregnancy, kidney failure…) and any drug allergies. It makes the check more accurate and safer.'
};
function cleanCondition(c) {
    return typeof c === 'string' ? c.trim().slice(0, 500) : '';
}
function needsCondition(res, lang) {
    return {
        status: 400,
        jsonBody: { error: NEEDS_CONDITION_MSG[lang === 'en' ? 'en' : 'ar'], needsCondition: true }
    };
}

// ---------------------------------------------------------------------
// البحث في قاعدة الأدوية الأردنية
// ---------------------------------------------------------------------
app.http('search-meds', {
    methods: ['GET', 'POST'],
    authLevel: 'anonymous',
    handler: async (request, context) => {
        try {
            const query = (request.query.get('q') || '').toLowerCase().trim();
            if (!query) {
                const meds = await getMedicines();
                return { jsonBody: meds.slice(0, 50) };
            }
            const { results, source } = await findMeds(query, 50);
            return { jsonBody: results, headers: { 'x-search-source': source } };
        } catch (err) {
            return { status: 500, jsonBody: { error: err.message } };
        }
    }
});

// ---------------------------------------------------------------------
// مساعد ترياق: chat / interactions / dosage / simplify / schedule
// ---------------------------------------------------------------------
app.http('tiryak', {
    methods: ['POST'],
    authLevel: 'anonymous',
    handler: async (request, context) => {
        try {
            const body = await request.json();
            const { message, serviceType = 'chat', lang = 'ar' } = body;
            const condition = cleanCondition(body.condition);
            if (!message || typeof message !== 'string') return { status: 400, jsonBody: { error: 'message is required' } };

            const matchedMeds = await matchMedsFromText(message, 2, 5);

            const dbContext = matchedMeds.length > 0
                ? `\nبيانات من سجل المؤسسة العامة للغذاء والدواء الأردنية (JFDA) ذات صلة:\n${JSON.stringify(matchedMeds)}`
                : "";

            const prompts = {
                chat: `أنت "ترياق" (Teryaq)، المساعد الصيدلاني الذكي لمنصة JO Pharma في الأردن. أجب بدقة واحترافية وباللغة العربية، واذكر المادة الفعالة والشركة والمستودع أو السعر بالدينار الأردني (JOD) إذا توفرت في السياق، ونبّه دائماً على استشارة الطبيب أو الصيدلي.${dbContext}`,
                dosage: `أنت حاسبة الجرعات الصيدلانية في JO Pharma. احسب الجرعة بدقة بناءً على الوزن والعمر والمادة الفعالة، واذكر الحد الأقصى اليومي بوضوح. إذا نقصت معلومة ضرورية (العمر أو الوزن أو التركيز) اطلبها ولا تخمّن.${dbContext}`,
                simplify: `أنت مساعد تبسيط النشرات الطبية في JO Pharma. اشرح النص الطبي بلغة عربية بسيطة يفهمها المريض العادي مع نقاط واضحة للاستخدام والتحذيرات.${dbContext}`,
                schedule: `أنت منظم مواعيد الأدوية في JO Pharma. رتب جدولاً يومياً للأدوية المذكورة مع مراعاة أخذها قبل أو بعد الأكل وتجنب تعارض الامتصاص.${dbContext}`
            };

            const reply = await askOpenAI((prompts[serviceType] || prompts.chat) + langNote(lang), message);
            return { jsonBody: { reply, matchedMedicines: matchedMeds } };
        } catch (err) {
            return { status: 500, jsonBody: { error: err.message } };
        }
    }
});

// ---------------------------------------------------------------------
// قراءة الوصفات وعلب الأدوية (Azure Vision OCR + OpenAI)
// الوصفة تتطلب المرض/التشخيص أولاً؛ العلبة لا تتطلبه
// ---------------------------------------------------------------------
app.http('vision', {
    methods: ['POST'],
    authLevel: 'anonymous',
    handler: async (request, context) => {
        try {
            const body = await request.json();
            const { imageBase64, mode = 'prescription', lang = 'ar' } = body;
            const condition = cleanCondition(body.condition);
            if (!imageBase64) return { status: 400, jsonBody: { error: 'imageBase64 is required' } };
            if (mode !== 'box' && condition.length < 3) return needsCondition(null, lang);

            const visionEndpoint = process.env.VisionEndpoint.replace(/\/$/, "");
            const visionKey = process.env.VisionApiKey;

            const imageBuffer = Buffer.from(imageBase64.replace(/^data:image\/\w+;base64,/, ""), 'base64');
            const ocrUrl = `${visionEndpoint}/computervision/imageanalysis:analyze?api-version=2024-02-01&features=read`;

            const visionRes = await fetch(ocrUrl, {
                method: 'POST',
                headers: { 'Ocp-Apim-Subscription-Key': visionKey, 'Content-Type': 'application/octet-stream' },
                body: imageBuffer
            });

            const visionData = await visionRes.json().catch(() => ({}));
            if (!visionRes.ok) {
                throw new Error('Vision: ' + (visionData.error?.message || 'HTTP ' + visionRes.status));
            }
            const extractedText = visionData.readResult?.blocks?.map(b => b.lines.map(l => l.text).join(' ')).join('\n') || "";

            // لا نترك النموذج يخمّن من نص فارغ
            if (extractedText.trim().length < 3) {
                return {
                    status: 422,
                    jsonBody: {
                        error: lang === 'en'
                            ? 'I could not read any text from the image. Retake the photo in good light, flat and close.'
                            : 'ما قدرت أقرأ نصاً من الصورة. صوّرها مرة ثانية بإضاءة جيدة، مسطّحة وقريبة.'
                    }
                };
            }

            const matchedMeds = await matchMedsFromText(extractedText, 3, 5);
            const dbContext = matchedMeds.length > 0 ? `\nأدوية مطابقة في السجل الأردني: ${JSON.stringify(matchedMeds)}` : "";

            const analysisPrompt = mode === 'box'
                ? `هذا نص مقروء من علبة دواء: "${extractedText}". حدد اسم الدواء التجاري والعلمي، استخدامه الرئيسي، وطابقه مع بيانات السجل الأردني. إذا النص غير كافٍ فقل ذلك ولا تخمّن.${dbContext}`
                : `هذا نص مستخرج (OCR) من وصفة طبية: "${extractedText}".
مرض/تشخيص المريض: "${condition}"
المطلوب:
1) اكتب أسماء الأدوية والجرعات والمدة كما هي مكتوبة. أي اسم أو رقم غير واضح اكتب بجانبه "غير واضح — اسأل الصيدلاني" ولا تخمّن أبداً.
2) قارن كل دواء مع المرض/التشخيص: هل يتناسب معه؟ وهل هناك تحذير خاص بهذه الحالة؟
3) نبّه على أي تداخل محتمل بين أدوية الوصفة.
4) أنهِ بتنبيه أن هذا للتوضيح فقط ولا يغني عن الصيدلاني.${dbContext}`;

            const summary = await askOpenAI(
                "أنت صيدلاني خبير في قراءة الوصفات وعلب الأدوية في الأردن. الدقة والسلامة أهم من الإجابة الكاملة." + langNote(lang),
                analysisPrompt
            );
            return { jsonBody: { extractedText, summary, matchedMedicines: matchedMeds } };
        } catch (err) {
            return { status: 500, jsonBody: { error: err.message } };
        }
    }
});

// ---------------------------------------------------------------------
// ترجمة (Azure Translator): POST { text, to: 'ar' | 'en', from?: 'en' }
// ---------------------------------------------------------------------
app.http('translate', {
    methods: ['POST'],
    authLevel: 'anonymous',
    handler: async (request, context) => {
        try {
            const { text, to = 'ar', from } = await request.json();
            if (!text || typeof text !== 'string') return { status: 400, jsonBody: { error: 'text is required' } };
            if (!/^[a-zA-Z-]{2,8}$/.test(to)) return { status: 400, jsonBody: { error: 'invalid target language' } };
            const out = await translateText(text.slice(0, 10000), to, from && /^[a-zA-Z-]{2,8}$/.test(from) ? from : undefined);
            return { jsonBody: out };
        } catch (err) {
            return { status: 500, jsonBody: { error: err.message } };
        }
    }
});

// ---------------------------------------------------------------------
// بناء فهرس AI Search من medicines.json (مرة واحدة، أو كلما تحدّثت القاعدة)
// authLevel: function ← يحتاج مفتاح الـ Function (?code=...) ولا يعمل بدونه
// الاستدعاء: POST https://<app>.azurewebsites.net/api/build-search-index?code=<function key>
// ---------------------------------------------------------------------
app.http('build-search-index', {
    methods: ['POST'],
    authLevel: 'function',
    handler: async (request, context) => {
        try {
            if (!searchEnabled()) return { status: 400, jsonBody: { error: 'SearchEndpoint / SearchApiKey are not set' } };
            const name = searchIndex();

            const schema = {
                name,
                fields: [
                    { name: 'id', type: 'Edm.String', key: true, filterable: true },
                    { name: 'name', type: 'Edm.String', searchable: true },
                    { name: 'active', type: 'Edm.String', searchable: true },
                    { name: 'company', type: 'Edm.String', searchable: true },
                    { name: 'warehouse_en', type: 'Edm.String', searchable: true },
                    { name: 'raw', type: 'Edm.String', searchable: false, retrievable: true }
                ]
            };
            const put = await fetch(`${searchBase()}/indexes/${name}?api-version=${SEARCH_API}`, {
                method: 'PUT', headers: searchHeaders(), body: JSON.stringify(schema)
            });
            if (!put.ok) throw new Error('create index: ' + (await put.text()));

            _medsCache = null; // اقرأ آخر نسخة من Blob
            const meds = await getMedicines();
            const str = v => (v == null ? '' : String(v));
            let uploaded = 0;
            for (let i = 0; i < meds.length; i += 500) {
                const batch = meds.slice(i, i + 500).map((m, j) => ({
                    '@search.action': 'mergeOrUpload',
                    id: String(i + j),
                    name: str(m.name), active: str(m.active), company: str(m.company), warehouse_en: str(m.warehouse_en),
                    raw: JSON.stringify(m)
                }));
                const up = await fetch(`${searchBase()}/indexes/${name}/docs/index?api-version=${SEARCH_API}`, {
                    method: 'POST', headers: searchHeaders(), body: JSON.stringify({ value: batch })
                });
                if (!up.ok) throw new Error(`upload batch ${i}: ` + (await up.text()));
                uploaded += batch.length;
            }
            return { jsonBody: { ok: true, index: name, uploaded } };
        } catch (err) {
            return { status: 500, jsonBody: { error: err.message } };
        }
    }
});

// ---------------------------------------------------------------------
// خدمات الصوت (Speech Token)
// ---------------------------------------------------------------------
app.http('speech-token', {
    methods: ['GET'],
    authLevel: 'anonymous',
    handler: async (request, context) => {
        try {
            const speechKey = process.env.SpeechApiKey;
            const speechEndpoint = process.env.SpeechEndpoint;
            const regionMatch = speechEndpoint.match(/https:\/\/([a-z0-9]+)\./i);
            const region = regionMatch ? regionMatch[1] : 'eastus';

            const tokenRes = await fetch(`https://${region}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, {
                method: 'POST',
                headers: { 'Ocp-Apim-Subscription-Key': speechKey }
            });
            const token = await tokenRes.text();
            return { jsonBody: { token, region } };
        } catch (err) {
            return { status: 500, jsonBody: { error: err.message } };
        }
    }
});

// ---------------------------------------------------------------------
// تحليل النصوص الطبية (Azure Language)
// ---------------------------------------------------------------------
app.http('analyze-language', {
    methods: ['POST'],
    authLevel: 'anonymous',
    handler: async (request, context) => {
        try {
            const { text } = await request.json();
            const langEndpoint = process.env.LanguageEndpoint.replace(/\/$/, "");
            const langKey = process.env.LanguageApiKey;

            const res = await fetch(`${langEndpoint}/language/:analyze-text?api-version=2023-04-01`, {
                method: 'POST',
                headers: { 'Ocp-Apim-Subscription-Key': langKey, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    kind: "KeyPhraseExtraction",
                    parameters: { modelVersion: "latest" },
                    analysisInput: { documents: [{ id: "1", language: "ar", text }] }
                })
            });
            const data = await res.json();
            return { jsonBody: data };
        } catch (err) {
            return { status: 500, jsonBody: { error: err.message } };
        }
    }
});

// ---------------------------------------------------------------------
// فحص سريع: يبيّن أي خدمة مربوطة فعلاً (بدون كشف أي مفاتيح)
// ---------------------------------------------------------------------
app.http('health', {
    methods: ['GET'],
    authLevel: 'anonymous',
    handler: async () => ({
        jsonBody: {
            ok: true,
            service: 'jopharma-api',
            openaiDeployment: openAIDeployment(),
            connected: {
                openai: !!(process.env.OpenAIEndpoint && process.env.OpenAIApiKey),
                vision: !!(process.env.VisionEndpoint && process.env.VisionApiKey),
                speech: !!(process.env.SpeechEndpoint && process.env.SpeechApiKey),
                language: !!(process.env.LanguageEndpoint && process.env.LanguageApiKey),
                translator: !!process.env.TranslatorApiKey,
                aiSearch: searchEnabled(),
                blob: !!process.env.StorageConnectionString
            }
        }
    })
});
