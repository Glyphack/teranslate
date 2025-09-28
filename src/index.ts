/**
 * Welcome to Cloudflare Workers! This is your first worker.
 *
 * - Run `npm run dev` in your terminal to start a development server
 * - Open a browser tab at http://localhost:8787/ to see your worker in action
 * - Run `npm run deploy` to publish your worker
 *
 * Bind resources to your worker in `wrangler.jsonc`. After adding bindings, a type definition for the
 * `Env` object can be regenerated with `npm run cf-typegen`.
 *
 * Learn more at https://developers.cloudflare.com/workers/
 */

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		switch (url.pathname) {
			case '/message':
				return new Response('Hello, World!');
			case '/random':
				return new Response(crypto.randomUUID());
			case '/translate': {
				if (request.method !== 'POST') {
					return new Response('Method Not Allowed', { status: 405 });
				}
				try {
					const { text, sourceLang, targetLangs } = await request.json<any>();
					if (!text || typeof text !== 'string' || !text.trim()) {
						return json({ error: "'text' must be a non-empty string." }, 400);
					}
					if (!sourceLang || !Array.isArray(targetLangs) || targetLangs.length !== 2) {
						return json({ error: "Provide 'sourceLang' and exactly two 'targetLangs'." }, 400);
					}
					if (text.length > 4000) {
						return json({ error: 'Text too long. Max 4000 characters.' }, 413);
					}

					const apiKey = (env as any)['GROQ_API_KEY'] as string | undefined;
					if (!apiKey) {
						return json({ error: 'Server misconfigured: GROQ_API_KEY is not set.' }, 500);
					}

					const translations = await translateWithGroq(apiKey, text, sourceLang, targetLangs);
					return json({ translations });
				} catch (err: any) {
					return json({ error: err?.message ?? String(err) }, 500);
				}
			}
			default:
				return new Response('Not Found', { status: 404 });
		}
	},
} satisfies ExportedHandler<Env>;

function json(obj: unknown, status = 200) {
	return new Response(JSON.stringify(obj), {
		status,
		headers: {
			'content-type': 'application/json; charset=utf-8',
			'cache-control': 'no-store',
		},
	});
}

async function translateWithGroq(apiKey: string, text: string, sourceLang: string, targetLangs: string[]) {
	const endpoint = 'https://api.groq.com/openai/v1/chat/completions';
	const system = [
		'You are a precise translation engine.',
		`Translate the user's message from ${sourceLang} into each of the following target languages: ${targetLangs.join(', ')}.`,
		`Return ONLY a minified JSON object with keys EXACTLY: ${targetLangs.map((t) => JSON.stringify(t)).join(', ')}.`,
		'Values must be the translations. No extra keys, no explanations, no backticks, no code fences.',
		'Preserve meaning, tone, and formatting where possible.',
	].join('\n');

	const body = {
		model: 'openai/gpt-oss-20b',
		temperature: 0.2,
		messages: [
			{ role: 'system', content: system },
			{ role: 'user', content: text },
		],
	};

	const res = await fetch(endpoint, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			Authorization: `Bearer ${apiKey}`,
		},
		body: JSON.stringify(body),
	});

	if (!res.ok) {
		const msg = await safeText(res);
		throw new Error(`Groq API error (${res.status}): ${msg}`);
	}

	const data = await res.json<any>();
	const content: string = data?.choices?.[0]?.message?.content || '';
	const parsed = safeParseJson(content);
	if (!parsed) {
		throw new Error('Model did not return valid JSON.');
	}
	const out: Record<string, string> = {};
	for (const t of targetLangs) {
		if (typeof (parsed as any)[t] !== 'string') {
			throw new Error(`Missing translation for ${t}.`);
		}
		out[t] = (parsed as any)[t];
	}
	return out;
}

async function safeText(res: Response) {
	try {
		return await res.text();
	} catch {
		return '';
	}
}

function safeParseJson(text: string) {
	if (!text) return null as any;
	let t = text.trim();
	if (t.startsWith('```') && t.endsWith('```')) {
		t = t.replace(/^```[a-zA-Z]*\n?/, '').replace(/```\s*$/, '');
	}
	const firstBrace = t.indexOf('{');
	const lastBrace = t.lastIndexOf('}');
	if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
		t = t.slice(firstBrace, lastBrace + 1);
	}
	try {
		return JSON.parse(t);
	} catch {
		return null as any;
	}
}
