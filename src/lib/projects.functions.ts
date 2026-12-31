import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { generateText } from "ai";
import { z } from "zod";
import { google } from "@ai-sdk/google";
import { createClient } from "@supabase/supabase-js";
import {
  INFLUENCER_DISCOUNT_PERCENT,
  normalizeReferralCode,
  computeDiscountedPrice,
  computeInfluencerCommission,
} from "@/lib/referral";
import { sanitizeHtml } from "@/lib/sanitize-html";

const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const AdminTokenSchema = z.object({ adminToken: z.string().min(10) });

function getAdminSigningSecret(): string {
  const secret = process.env.ADMIN_SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) {
    throw new Error("Server signing secret is not configured.");
  }
  return secret;
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await globalThis.crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function signAdminToken(email: string): Promise<{ adminToken: string; expiresAt: number }> {
  const expiresAt = Date.now() + ADMIN_SESSION_TTL_MS;
  const payload = `${email.toLowerCase()}|${expiresAt}`;
  const sig = await hmacSha256Hex(getAdminSigningSecret(), payload);
  const encodedPayload = Buffer.from(payload, "utf8").toString("base64url");
  return { adminToken: `${encodedPayload}.${sig}`, expiresAt };
}

async function requireValidAdminToken(token: string): Promise<{ email: string; expiresAt: number }> {
  if (!token || !token.includes(".")) {
    throw new Error("Unauthorized: missing admin session.");
  }
  const [encodedPayload, sig] = token.split(".");
  if (!encodedPayload || !sig) {
    throw new Error("Unauthorized: malformed admin session.");
  }
  const payload = Buffer.from(encodedPayload, "base64url").toString("utf8");
  const expectedSig = await hmacSha256Hex(getAdminSigningSecret(), payload);
  if (!constantTimeEqual(sig, expectedSig)) {
    throw new Error("Unauthorized: invalid admin session signature.");
  }
  const [email, expStr] = payload.split("|");
  const expiresAt = Number(expStr);
  if (!email || !Number.isFinite(expiresAt) || Date.now() > expiresAt) {
    throw new Error("Unauthorized: admin session expired. Please sign in again.");
  }
  return { email, expiresAt };
}

export const adminLogin = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z.object({
      email: z.string().email().max(200),
      password: z.string().min(1).max(200),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    const inputEmail = data.email.trim().toLowerCase();
    const envEmail = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
    const envPass = process.env.ADMIN_PASSWORD || "";

    // 1. Environment-backed admin credentials check
    if (envEmail && envPass && constantTimeEqual(inputEmail, envEmail) && constantTimeEqual(data.password, envPass)) {
      const { adminToken, expiresAt } = await signAdminToken(inputEmail);
      return { success: true, adminToken, expiresAt, email: inputEmail };
    }

    // 2. Fallback: Supabase Auth user whose email is in ADMIN_ALLOWED_EMAILS or app_metadata.role === 'admin'
    const supabaseUrl = process.env.SUPABASE_URL;
    const anonKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    if (supabaseUrl && anonKey) {
      const authClient = createClient(supabaseUrl, anonKey, { auth: { persistSession: false } });
      const { data: signInData, error: signInErr } = await authClient.auth.signInWithPassword({
        email: inputEmail,
        password: data.password,
      });
      if (!signInErr && signInData?.user) {
        const allowed = (process.env.ADMIN_ALLOWED_EMAILS || "")
          .split(",")
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean);
        const isRoleAdmin = signInData.user.app_metadata?.role === "admin";
        if (isRoleAdmin || (allowed.length > 0 && allowed.includes(inputEmail))) {
          const { adminToken, expiresAt } = await signAdminToken(inputEmail);
          return { success: true, adminToken, expiresAt, email: inputEmail };
        }
      }
    }

    if (!envEmail || !envPass) {
      throw new Error("Admin credentials are not configured on the server (set ADMIN_EMAIL and ADMIN_PASSWORD).");
    }
    throw new Error("Invalid admin email or password.");
  });

export const verifyAdminSession = createServerFn({ method: "POST" })
  .validator((d: unknown) => AdminTokenSchema.parse(d))
  .handler(async ({ data }) => {
    try {
      const session = await requireValidAdminToken(data.adminToken);
      return { valid: true, email: session.email, expiresAt: session.expiresAt };
    } catch {
      return { valid: false };
    }
  });

function getServiceSupabaseClient() {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supabaseUrl = process.env.SUPABASE_URL;
  if (!supabaseUrl || !serviceKey) {
    throw new Error("Supabase environment configuration missing on server.");
  }
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });
}

function isMissingSchemaError(err: any): boolean {
  const msg = String(err?.message || "").toLowerCase();
  return msg.includes("schema cache") || msg.includes("does not exist") || err?.code === "42P01";
}

async function verifyRazorpayHmac(orderId: string, paymentId: string, signature: string, secret: string): Promise<boolean> {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await globalThis.crypto.subtle.sign("HMAC", key, enc.encode(`${orderId}|${paymentId}`));
  const expectedHex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return expectedHex === signature;
}

const IdInput = z.object({ id: z.string().uuid() });

export const createProject = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ title: z.string().min(1).max(120), description: z.string().max(50000).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: proj, error } = await context.supabase
      .from("projects")
      .insert({
        user_id: context.userId,
        title: data.title,
        description: data.description ?? null,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return { id: proj.id as string };
  });

export const listProjects = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("projects")
      .select("id, title, description, status, source, tech_stack, code, created_at, updated_at")
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const getProject = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => IdInput.parse(d))
  .handler(async ({ data, context }) => {
    const [{ data: project, error: pe }, { data: messages, error: me }] = await Promise.all([
      context.supabase.from("projects").select("*").eq("id", data.id).single(),
      context.supabase
        .from("chat_messages")
        .select("id, role, parts, created_at")
        .eq("project_id", data.id)
        .order("created_at", { ascending: true }),
    ]);
    if (pe) throw new Error(pe.message);
    if (me) throw new Error(me.message);
    return { project, messages: messages ?? [] };
  });

export const getProfile = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("profiles")
      .select("*")
      .eq("id", context.userId)
      .single();
    if (error) throw new Error(error.message);
    return data;
  });

async function generateArtifact(prompt: string) {
  const geminiKey = process.env.GEMINI_API_KEY;
  const deepseekKey = process.env.DEEPSEEK_API_KEY;

  let modelInstance: any;

  if (geminiKey) {
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = geminiKey;
    modelInstance = google("gemini-2.5-flash");
  } else if (deepseekKey) {
    const { createOpenAI } = await import("@ai-sdk/openai");
    const deepseek = createOpenAI({
      baseURL: "https://api.deepseek.com",
      apiKey: deepseekKey,
    });
    modelInstance = deepseek("deepseek-chat");
  } else {
    throw new Error("Missing API keys (GEMINI_API_KEY or DEEPSEEK_API_KEY)");
  }

  const { text } = await generateText({
    model: modelInstance,
    prompt,
  });
  return text;
}

async function loadContext(supabase: any, id: string) {
  const { data: project } = await supabase.from("projects").select("*").eq("id", id).single();
  const { data: messages } = await supabase
    .from("chat_messages")
    .select("role, parts")
    .eq("project_id", id)
    .order("created_at", { ascending: true });
  const transcript = (messages ?? [])
    .map((m: any) => {
      const text = (m.parts as any[])
        ?.map((p) => (p?.type === "text" ? p.text : ""))
        .join("");
      return `${m.role.toUpperCase()}: ${text}`;
    })
    .join("\n\n");
  return { project, transcript };
}

export const generateReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => IdInput.parse(d))
  .handler(async ({ data, context }) => {
    const { data: profile } = await context.supabase
      .from("profiles")
      .select("tokens, used_tokens")
      .eq("id", context.userId)
      .single();

    if (!profile || (profile.tokens ?? 0) <= 0) {
      throw new Error("Insufficient tokens. Please buy more tokens to generate report.");
    }

    const { project, transcript } = await loadContext(context.supabase, data.id);
    const prompt = `You are writing a professional academic project report in clean, raw HTML (do not enclose it in markdown blocks or write \`\`\`html blocks) for the project described below.
    
Title: ${project.title}
Description: ${project.description ?? "(none)"}

Chat transcript with the mentor (contains the code and design decisions):
${transcript || "(no chat yet — infer a reasonable report from the title/description)"}

The report MUST follow this exact structure and include all the specified details:

<h1>INDEX</h1>
<table border="1" style="width:100%; border-collapse:collapse; margin-bottom:20px;">
  <thead>
    <tr><th style="padding: 8px; text-align: left; background-color: #f8f9fa;">Sr. No.</th><th style="padding: 8px; text-align: left; background-color: #f8f9fa;">CHAPTER</th><th style="padding: 8px; text-align: left; background-color: #f8f9fa;">Page No.</th></tr>
  </thead>
  <tbody>
    <tr><td></td><td>ABSTRACT</td><td>1</td></tr>
    <tr><td></td><td>LIST OF FIGURES</td><td>2</td></tr>
    <tr><td></td><td>LIST OF TABLES</td><td>3</td></tr>
    <tr><td>1</td><td>INTRODUCTION</td><td></td></tr>
    <tr><td></td><td>&nbsp;&nbsp;1.1 Problem Definition</td><td>1</td></tr>
    <tr><td></td><td>&nbsp;&nbsp;1.2 Present System In Use</td><td>2</td></tr>
    <tr><td></td><td>&nbsp;&nbsp;1.3 Flaws In Present System</td><td>2</td></tr>
    <tr><td></td><td>&nbsp;&nbsp;1.4 Need Of New System</td><td>2</td></tr>
    <tr><td></td><td>&nbsp;&nbsp;1.5 Proposed System</td><td>3</td></tr>
    <tr><td>2</td><td>DETAILED SYSTEM DESIGN</td><td></td></tr>
    <tr><td></td><td>&nbsp;&nbsp;2.1 System Flow Chart</td><td>5</td></tr>
    <tr><td></td><td>&nbsp;&nbsp;2.2 Structure Diagram Of Each Module</td><td>6</td></tr>
    <tr><td></td><td>&nbsp;&nbsp;2.3 Data Dictionary</td><td>7</td></tr>
    <tr><td></td><td>&nbsp;&nbsp;2.4 Data Flow Diagrams</td><td>8</td></tr>
    <tr><td>3</td><td>SOFTWARE / HARDWARE DETAILS</td><td></td></tr>
    <tr><td></td><td>&nbsp;&nbsp;3.1 Choice Of A Language Used</td><td>11</td></tr>
    <tr><td></td><td>&nbsp;&nbsp;3.2 Hardware / Software Specification</td><td>11</td></tr>
    <tr><td>4</td><td>SYSTEM DESIGN</td><td></td></tr>
    <tr><td></td><td>&nbsp;&nbsp;4.1 Program Listing</td><td>15</td></tr>
    <tr><td></td><td>&nbsp;&nbsp;4.2 Input Screens</td><td>15</td></tr>
    <tr><td></td><td>&nbsp;&nbsp;4.3 Output Screens / Reports</td><td>16</td></tr>
    <tr><td>5</td><td>USER DOCUMENTATION</td><td></td></tr>
    <tr><td></td><td>&nbsp;&nbsp;5.1 Implementation, Program Execution & Testing</td><td>39</td></tr>
    <tr><td>6</td><td>CONCLUSION</td><td></td></tr>
    <tr><td></td><td>&nbsp;&nbsp;6.1 Limitations Of The System</td><td>43</td></tr>
    <tr><td></td><td>&nbsp;&nbsp;6.2 Future Scope</td><td>44</td></tr>
    <tr><td>7</td><td>REFERENCES</td><td>46</td></tr>
    <tr><td>8</td><td>ANNEXURE</td><td>48</td></tr>
  </tbody>
</table>

<h1>ABSTRACT</h1>
<p>[Provide a clear academic abstract describing the system, objectives, technology stack, architecture layers (Controller, Service, Repository, Entity, DB), and main highlights]</p>

<h1>LIST OF FIGURES</h1>
<ul>
  <li>1. Detailed System Flow Chart</li>
  <li>2. DFD Level Flow Chart</li>
  <li>3. Structure Diagram of the System</li>
  <li>4. Data Dictionary Flow</li>
</ul>

<h1>LIST OF TABLES</h1>
<ul>
  <li>1. User Roles and Access Details</li>
  <li>2. Database Schema Structure</li>
  <li>3. Technology Stack Used</li>
  <li>4. System Workflow Summary</li>
  <li>5. User Roles and Permissions</li>
  <li>6. Core Modules of the System</li>
  <li>7. Testing Summary</li>
</ul>

<h1>1 INTRODUCTION</h1>
<h2>1.1 PROBLEM DEFINITION</h2>
<p>[Detailed definition of the problem this project solves based on the project parameters]</p>
<h2>1.2 PRESENT SYSTEM IN USE</h2>
<p>[Describe current manual/basic systems in use or common existing designs]</p>
<h2>1.3 FLAWS IN PRESENT SYSTEM</h2>
<p>[List security vulnerabilities, duplication, lack of scalability, and manual inefficiency issues]</p>
<h2>1.4 NEED OF NEW SYSTEM</h2>
<p>[Explain the core business benefits of automating this workflow and building the new system]</p>
<h2>1.5 PROPOSED SYSTEM</h2>
<p>[Provide proposed system description, tech stack, and module outline]</p>

<h1>2 DETAILED SYSTEM DESIGN</h1>
<h2>2.1 SYSTEM FLOW CHART</h2>
<p>[Step-by-step description of logical system workflow]</p>
<h2>2.2 STRUCTURE DIAGRAM OF EACH MODULE</h2>
<p>[Outline structure of User Auth, Main Features, Core logic modules, etc.]</p>
<h2>2.3 DATA DICTIONARY</h2>
<p>[Tabular dictionary detail list of tables and columns used]</p>
<h2>2.4 DATA FLOW DIAGRAMS</h2>
<p>[Flow of data between users and components]</p>

<h1>3 SOFTWARE / HARDWARE DETAILS</h1>
<h2>3.1 CHOICE OF LANGUAGE USED</h2>
[Justify coding language, frameworks, DB, build tool choices]
<h2>3.2 HARDWARE / SOFTWARE SPECIFICATION</h2>
<p>[State specs: Intel i3/i5, 4GB/8GB RAM, Windows/Linux, Java/Python, MySQL, etc.]</p>

<h1>4 SYSTEM DESIGN</h1>
<h2>4.1 PROGRAM LISTING</h2>
<p>[List key files, classes, components, or source codes and explain their purposes]</p>
<h2>4.2 INPUT SCREENS</h2>
<p>[Describe inputs: login, sign up, features creation]</p>
<h2>4.3 OUTPUT SCREENS / REPORTS</h2>
<p>[Describe results output: dashboards, lists, metrics]</p>

<h1>5 USER DOCUMENTATION</h1>
<h2>5.1 IMPLEMENTATION, PROGRAM EXECUTION & TESTING</h2>
<p>[Detailed test cases, results, and execution guides]</p>

<h1>6 CONCLUSION</h1>
<h2>6.1 LIMITATIONS OF THE SYSTEM</h2>
<p>[List current system limits, internet dependencies, hosting constraints, etc.]</p>
<h2>6.2 FUTURE SCOPE</h2>
<p>[Outline future extensions like mobile app, API support, payment gateways]</p>

<h1>7 REFERENCES</h1>
<p>[Standard bibliography, textbooks, official documentations, stackoverflow, online tutorials]</p>

<h1>8 ANNEXURE</h1>
<p>[Optional annexure guidelines and standard code segments]</p>

IMPORTANT: Output the report as raw HTML content ONLY. Do not use markdown syntax, markdown blocks, or surround with backticks. Start with index/abstract directly. Make it comprehensive, detailed, and at least 1500 words.`;
    const report = await generateArtifact(prompt);

    // Deduct 1 token and increment used tokens
    const currentT = profile?.tokens ?? 0;
    const currentUsed = profile?.used_tokens ?? 0;
    await context.supabase
      .from("profiles")
      .update({
        tokens: Math.max(0, currentT - 1),
        used_tokens: currentUsed + 1
      })
      .eq("id", context.userId);

    await context.supabase.from("projects").update({ report }).eq("id", data.id);
    return { report };
  });

export const generateViva = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => IdInput.parse(d))
  .handler(async ({ data, context }) => {
    const { data: profile } = await context.supabase
      .from("profiles")
      .select("tokens, used_tokens")
      .eq("id", context.userId)
      .single();

    if (!profile || (profile.tokens ?? 0) <= 0) {
      throw new Error("Insufficient tokens. Please buy more tokens to generate viva questions.");
    }

    const { project, transcript } = await loadContext(context.supabase, data.id);
    const prompt = `Generate 20 likely viva / interview questions with detailed model answers for the following student project. Format as Markdown with numbered questions and answers in italics.

Project: ${project.title}
Description: ${project.description ?? ""}

Context:
${transcript || "(none)"}

Include a mix of: (a) conceptual/theory (b) implementation specifics (c) troubleshooting (d) 3-5 "why did you choose X" questions. Keep answers short and honest.`;
    const viva = await generateArtifact(prompt);

    // Deduct 1 token and increment used tokens
    const currentT = profile?.tokens ?? 0;
    const currentUsed = profile?.used_tokens ?? 0;
    await context.supabase
      .from("profiles")
      .update({
        tokens: Math.max(0, currentT - 1),
        used_tokens: currentUsed + 1
      })
      .eq("id", context.userId);

    await context.supabase.from("projects").update({ viva_questions: viva }).eq("id", data.id);
    return { viva };
  });

export type Slide = { title: string; bullets: string[]; notes?: string };

export const generateSlides = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => IdInput.parse(d))
  .handler(async ({ data, context }): Promise<{ slides: Slide[] }> => {
    const { data: profile } = await context.supabase
      .from("profiles")
      .select("tokens, used_tokens")
      .eq("id", context.userId)
      .single();

    if (!profile || (profile.tokens ?? 0) <= 0) {
      throw new Error("Insufficient tokens. Please buy more tokens to generate slides.");
    }

    const { project, transcript } = await loadContext(context.supabase, data.id);
    const prompt = `Create a 10-slide presentation deck for this student project. Return ONLY valid JSON of the form:
{"slides":[{"title":"...","bullets":["...","..."],"notes":"..."}, ...]}
No prose before or after. Exactly 10 slides.

Suggested slides: 1 Title, 2 Problem, 3 Objectives, 4 Literature/Motivation, 5 System Architecture, 6 Tech Stack, 7 Modules, 8 How it Works (demo flow), 9 Results/Screenshots, 10 Conclusion & Future Work.

Project title: ${project.title}
Description: ${project.description ?? ""}

Context:
${transcript || "(none)"}`;
    const text = await generateArtifact(prompt);
    const match = text.match(/\{[\s\S]*\}/);
    let slides: Slide[] = [];
    if (match) {
      try {
        const parsed = JSON.parse(match[0]) as { slides?: Slide[] };
        slides = parsed.slides ?? [];
      } catch {
        slides = [];
      }
    }

    // Deduct 1 token and increment used tokens
    const currentT = profile?.tokens ?? 0;
    const currentUsed = profile?.used_tokens ?? 0;
    await context.supabase
      .from("profiles")
      .update({
        tokens: Math.max(0, currentT - 1),
        used_tokens: currentUsed + 1
      })
      .eq("id", context.userId);

    await context.supabase.from("projects").update({ slides: slides as never }).eq("id", data.id);
    return { slides };
  });

export const deleteProject = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => IdInput.parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("projects").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const listRegisteredUsers = createServerFn({ method: "GET" })
  .validator((d: unknown) => AdminTokenSchema.parse(d))
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();

    const { data: users, error } = await serviceClient
      .from("profiles")
      .select("id, email, full_name, plan, tokens, created_at")
      .order("created_at", { ascending: false });

    if (error) {
      throw new Error("Supabase query failed: " + error.message);
    }

    return users || [];
  });

export const createRazorpayOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ amount: z.number() }).parse(d))
  .handler(async ({ data }) => {
    const keyId = process.env.VITE_RAZORPAY_KEY_ID || "rzp_test_T9aKebvfGIfoPs";
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (!keySecret) {
      console.warn("RAZORPAY_KEY_SECRET is not configured on the server. Falling back to frontend-only capture.");
      return { orderId: null };
    }

    try {
      const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
      const res = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Basic ${auth}`,
        },
        body: JSON.stringify({
          amount: Math.round(data.amount * 100), // Convert to Paisa cents
          currency: "INR",
          receipt: `rcpt_${Date.now().toString().slice(-8)}`,
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Razorpay API error: ${errText}`);
      }

      const order = await res.json();
      return { orderId: order.id as string };
    } catch (err: any) {
      console.error("Error creating Razorpay order:", err);
      throw new Error(err.message || "Failed to create payment order");
    }
  });

export const getSalesStatistics = createServerFn({ method: "GET" })
  .validator((d: unknown) => AdminTokenSchema.parse(d))
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();

    const { data: rows, error } = await serviceClient
      .from("billing_transactions")
      .select("id, item_name, amount, created_at, status")
      .like("item_name", "Library:%")
      .eq("status", "Paid")
      .order("created_at", { ascending: false });

    if (error) {
      throw new Error("Supabase query failed: " + error.message);
    }

    return rows || [];
  });

export const submitContactQuery = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z.object({
      name: z.string().min(1).max(200),
      email: z.string().email().max(200),
      phone: z.string().max(50).nullable().optional(),
      message: z.string().min(1).max(5000),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const supabaseUrl = process.env.SUPABASE_URL;

    if (!supabaseUrl || !serviceKey) {
      throw new Error("Supabase environment configuration missing on server.");
    }

    const serviceClient = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false },
    });

    const { error } = await serviceClient.from("contact_queries").insert({
      name: data.name.trim(),
      email: data.email.trim(),
      phone: data.phone?.trim() || null,
      message: data.message.trim(),
    });

    if (error) {
      throw new Error(error.message);
    }

    return { success: true };
  });

export const listContactQueries = createServerFn({ method: "GET" })
  .validator((d: unknown) => AdminTokenSchema.parse(d))
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();

    const { data: rows, error } = await serviceClient
      .from("contact_queries")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) {
      throw new Error(error.message);
    }

    return rows || [];
  });

export const deleteContactQuery = createServerFn({ method: "POST" })
  .validator((d: unknown) => AdminTokenSchema.extend({ id: z.string() }).parse(d))
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();

    const { error } = await serviceClient
      .from("contact_queries")
      .delete()
      .eq("id", data.id);

    if (error) {
      throw new Error(error.message);
    }

    return { success: true };
  });

export const listContributorsWithStats = createServerFn({ method: "GET" })
  .validator((d: unknown) => AdminTokenSchema.parse(d))
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();

    // 1. Fetch contributor profiles
    const { data: contribProfiles } = await serviceClient
      .from("contributor_profiles")
      .select("*")
      .order("created_at", { ascending: false });

    // 2. Fetch all user profiles for name/email fallback
    const { data: userProfiles } = await serviceClient
      .from("profiles")
      .select("id, email, full_name, avatar_url, created_at");

    // 3. Fetch all library projects
    const { data: allProjects } = await serviceClient
      .from("library_projects")
      .select("id, title, price, contributor_id, contributor_name, commission_rate, sales_count, status, is_approved, created_at");

    // 4. Fetch all payouts
    const { data: allPayouts } = await serviceClient
      .from("contributor_payouts")
      .select("*")
      .order("created_at", { ascending: false });

    // 5. Fetch all billing transactions
    const { data: allTransactions } = await serviceClient
      .from("billing_transactions")
      .select("id, item_name, amount, payment_id, status, created_at")
      .eq("status", "Paid");

    // Map profiles by ID
    const userMap = new Map();
    (userProfiles || []).forEach((u: any) => userMap.set(u.id, u));

    // Group contributors: from contributor_profiles, or any user that has projects with contributor_id
    const contributorIds = new Set<string>();
    (contribProfiles || []).forEach((cp: any) => contributorIds.add(cp.id));
    (allProjects || []).forEach((p: any) => {
      if (p.contributor_id) contributorIds.add(p.contributor_id);
    });

    const contributorsList = Array.from(contributorIds).map((cId) => {
      const cp = (contribProfiles || []).find((p: any) => p.id === cId) || {};
      const u = userMap.get(cId) || {};

      // Their projects
      const myProjects = (allProjects || []).filter((p: any) => p.contributor_id === cId);
      const approvedProjects = myProjects.filter((p: any) => p.status === "published" || p.is_approved === true);

      // Their payouts
      const myPayouts = (allPayouts || []).filter((pay: any) => pay.contributor_id === cId);
      const totalWithdrawn = myPayouts
        .filter((pay: any) => pay.status === "completed")
        .reduce((sum: number, pay: any) => sum + Number(pay.amount || 0), 0);

      // Compute total units sold and earnings from projects & billing
      let unitsSold = 0;
      let grossSales = 0;
      let totalEarned = 0;
      const salesEvents: any[] = [];

      myProjects.forEach((proj: any) => {
        const rate = 0.7; // Standard 70% creator commission
        const projPrice = Number(proj.price || 0);
        const projSales = Number(proj.sales_count || 0);

        // Check if there are real transactions matching this project
        const matchingTxns = (allTransactions || []).filter((t: any) =>
          t.item_name && t.item_name.includes(proj.title)
        );

        if (matchingTxns.length > 0) {
          matchingTxns.forEach((tx: any) => {
            const saleAmt = Number(tx.amount || projPrice);
            const earnAmt = Math.round(saleAmt * rate);
            unitsSold += 1;
            grossSales += saleAmt;
            totalEarned += earnAmt;
            salesEvents.push({
              id: tx.id,
              type: "sale",
              title: proj.title,
              amount: earnAmt,
              gross_amount: saleAmt,
              commission_rate: Math.round(rate * 100),
              created_at: tx.created_at,
              payment_id: tx.payment_id,
            });
          });
        } else if (projSales > 0) {
          const totalFromProjSales = Math.round(projPrice * rate * projSales);
          unitsSold += projSales;
          grossSales += projPrice * projSales;
          totalEarned += totalFromProjSales;
          salesEvents.push({
            id: `proj-sales-${proj.id}`,
            type: "sale",
            title: proj.title,
            amount: totalFromProjSales,
            gross_amount: projPrice * projSales,
            commission_rate: Math.round(rate * 100),
            created_at: proj.created_at,
            units: projSales,
          });
        }
      });

      // Contributor profile total_earnings override if larger
      if (cp.total_earnings && Number(cp.total_earnings) > totalEarned) {
        totalEarned = Number(cp.total_earnings);
      }

      const unpaidBalance = Math.max(0, totalEarned - totalWithdrawn);

      return {
        id: cId,
        name: cp.full_name || u.full_name || "Academic Contributor",
        email: cp.email || u.email || "No email",
        phone: cp.phone || "",
        avatar_url: cp.avatar_url || u.avatar_url || "",
        created_at: cp.created_at || u.created_at || new Date().toISOString(),
        projects_count: approvedProjects.length,
        total_projects: myProjects.length,
        units_sold: unitsSold,
        gross_sales: grossSales,
        lifetime_earnings: totalEarned,
        total_withdrawn: totalWithdrawn,
        unpaid_balance: unpaidBalance,
        preferred_payout_method: cp.preferred_payout_method || (cp.bank_account ? "bank" : "upi"),
        upi_id: cp.upi_id || "",
        bank_name: cp.bank_name || "",
        bank_account: cp.bank_account || "",
        bank_ifsc: cp.bank_ifsc || "",
        account_holder_name: cp.account_holder_name || cp.full_name || u.full_name || "",
        payouts: myPayouts,
        sales_events: salesEvents,
      };
    });

    const totalContributors = contributorsList.length;
    const totalEarnings = contributorsList.reduce((acc, c) => acc + c.lifetime_earnings, 0);
    const totalDisbursed = contributorsList.reduce((acc, c) => acc + c.total_withdrawn, 0);
    const pendingWeeklySettlement = contributorsList.reduce((acc, c) => acc + c.unpaid_balance, 0);

    return {
      contributors: contributorsList,
      summary: {
        totalContributors,
        totalEarnings,
        totalDisbursed,
        pendingWeeklySettlement,
      },
    };
  });

export const recordContributorPayout = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    AdminTokenSchema.extend({
      contributor_id: z.string().uuid(),
      amount: z.number().positive(),
      payout_method: z.enum(["upi", "bank"]),
      payout_details: z.record(z.any()),
      utr_reference: z.string().min(1),
      notes: z.string().optional(),
    }).parse(d)
  )
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();

    // 1. Insert into contributor_payouts
    const { data: payout, error: pError } = await serviceClient
      .from("contributor_payouts")
      .insert({
        contributor_id: data.contributor_id,
        amount: data.amount,
        payout_method: data.payout_method,
        payout_details: data.payout_details,
        utr_reference: data.utr_reference.trim(),
        notes: data.notes?.trim() || "Weekly automated payout",
        status: "completed",
        processed_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (pError) {
      throw new Error("Failed to record payout: " + pError.message);
    }

    // 2. Increment total_withdrawn in contributor_profiles
    const { data: existingProfile } = await serviceClient
      .from("contributor_profiles")
      .select("total_withdrawn")
      .eq("id", data.contributor_id)
      .maybeSingle();

    const newWithdrawn = (Number(existingProfile?.total_withdrawn) || 0) + data.amount;

    await serviceClient
      .from("contributor_profiles")
      .update({
        total_withdrawn: newWithdrawn,
        updated_at: new Date().toISOString(),
      })
      .eq("id", data.contributor_id);

    return { success: true, payout };
  });

// =====================================================================
// Influencer / Partner Referral Program Server Functions
// =====================================================================

const PayoutDetailsSchema = z.object({
  upi_id: z.string().max(120).optional(),
  upi_name: z.string().max(120).optional(),
  bank_name: z.string().max(120).optional(),
  bank_account: z.string().max(60).optional(),
  bank_ifsc: z.string().max(30).optional(),
  account_holder_name: z.string().max(120).optional(),
});

export const trackReferralClick = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z.object({
      referralCode: z.string().min(2).max(32),
      landingPath: z.string().max(300).optional(),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    const code = normalizeReferralCode(data.referralCode);
    if (!code) return { tracked: false };

    const serviceClient = getServiceSupabaseClient();
    const { data: influencer, error } = await serviceClient
      .from("influencer_profiles")
      .select("id, status")
      .eq("referral_code", code)
      .maybeSingle();

    if (error) {
      if (isMissingSchemaError(error)) return { tracked: false };
      throw new Error(error.message);
    }
    if (!influencer || influencer.status !== "active") {
      return { tracked: false };
    }

    const { error: clickErr } = await serviceClient.from("referral_clicks").insert({
      influencer_id: influencer.id,
      referral_code: code,
      landing_path: data.landingPath || "/",
    });

    if (clickErr && !isMissingSchemaError(clickErr)) {
      console.warn("Failed to log referral click:", clickErr.message);
    }
    return { tracked: true };
  });

export const resolveReferralCoupon = createServerFn({ method: "GET" })
  .validator((d: unknown) => z.object({ code: z.string().min(1).max(40) }).parse(d))
  .handler(async ({ data }) => {
    const code = normalizeReferralCode(data.code);
    if (!code) return { valid: false, reason: "Invalid coupon code" };

    const serviceClient = getServiceSupabaseClient();
    const { data: coupon, error } = await serviceClient
      .from("coupons")
      .select("*")
      .eq("code", code)
      .eq("active", true)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!coupon) {
      return { valid: false, reason: "Invalid, inactive, or expired coupon code" };
    }

    if (coupon.influencer_id) {
      const { data: inf, error: infErr } = await serviceClient
        .from("influencer_profiles")
        .select("id, name, referral_code, status")
        .eq("id", coupon.influencer_id)
        .maybeSingle();
      if (!infErr && inf && inf.status !== "active") {
        return { valid: false, reason: "This referral partner code is currently paused" };
      }
      return { valid: true, coupon, influencer: inf || null };
    }

    return { valid: true, coupon, influencer: null };
  });

export const registerInfluencerPartner = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({
      name: z.string().min(2).max(120),
      phone: z.string().max(30).optional(),
      social_handle: z.string().min(2).max(120),
      platform: z.enum(["instagram", "youtube", "telegram", "linkedin", "other"]),
      referral_code: z.string().min(4).max(16),
      preferred_payout_method: z.enum(["upi", "bank"]),
      payout_details: PayoutDetailsSchema,
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const code = normalizeReferralCode(data.referral_code);
    if (code.length < 4 || code.length > 16) {
      throw new Error("Referral code must be 4 to 16 letters or numbers.");
    }

    const serviceClient = getServiceSupabaseClient();
    const { data: existingProfile, error: existingErr } = await serviceClient
      .from("influencer_profiles")
      .select("*")
      .eq("user_id", context.userId)
      .maybeSingle();

    if (existingErr) {
      if (isMissingSchemaError(existingErr)) {
        throw new Error("Database migration required: run supabase_schema_influencer_referrals.sql in Supabase SQL Editor first.");
      }
      throw new Error(existingErr.message);
    }

    if (existingProfile) {
      return { profile: existingProfile, alreadyRegistered: true };
    }

    // Ensure code isn't already claimed by another influencer or admin promo coupon
    const [{ data: codeTakenInf }, { data: codeTakenCoupon }] = await Promise.all([
      serviceClient.from("influencer_profiles").select("id").eq("referral_code", code).maybeSingle(),
      serviceClient.from("coupons").select("id").eq("code", code).maybeSingle(),
    ]);
    if (codeTakenInf || codeTakenCoupon) {
      throw new Error(`The code "${code}" is already taken. Please choose another unique code.`);
    }

    const { data: authUserRes } = await serviceClient.auth.admin.getUserById(context.userId);
    const verifiedEmail = authUserRes?.user?.email || "partner@projectbyai.com";

    const { data: newProfile, error: insErr } = await serviceClient
      .from("influencer_profiles")
      .insert({
        user_id: context.userId,
        name: data.name.trim(),
        email: verifiedEmail,
        phone: data.phone?.trim() || null,
        social_handle: data.social_handle.trim(),
        platform: data.platform,
        referral_code: code,
        status: "active",
        preferred_payout_method: data.preferred_payout_method,
        payout_details: data.payout_details,
      })
      .select()
      .single();

    if (insErr) throw new Error(insErr.message);

    // Create linked 10% student discount coupon automatically
    const { error: couponErr } = await serviceClient.from("coupons").insert({
      code,
      discount_type: "percentage",
      discount_value: INFLUENCER_DISCOUNT_PERCENT,
      active: true,
      influencer_id: newProfile.id,
      is_influencer_coupon: true,
    });

    if (couponErr) {
      // Roll back profile if coupon creation fails so state remains consistent
      await serviceClient.from("influencer_profiles").delete().eq("id", newProfile.id);
      throw new Error("Could not create partner coupon code: " + couponErr.message);
    }

    return { profile: newProfile, alreadyRegistered: false };
  });

export const getMyInfluencerDashboard = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const serviceClient = getServiceSupabaseClient();

    const { data: profile, error: profErr } = await serviceClient
      .from("influencer_profiles")
      .select("*")
      .eq("user_id", context.userId)
      .maybeSingle();

    if (profErr) {
      if (isMissingSchemaError(profErr)) {
        return { schemaReady: false, profile: null };
      }
      throw new Error(profErr.message);
    }

    if (!profile) {
      return { schemaReady: true, profile: null };
    }

    const [{ count: clicksCount }, { data: commissions }, { data: payouts }] = await Promise.all([
      serviceClient
        .from("referral_clicks")
        .select("id", { count: "exact", head: true })
        .eq("influencer_id", profile.id),
      serviceClient
        .from("referral_commissions")
        .select("*")
        .eq("influencer_id", profile.id)
        .order("created_at", { ascending: false }),
      serviceClient
        .from("influencer_payouts")
        .select("*")
        .eq("influencer_id", profile.id)
        .order("created_at", { ascending: false }),
    ]);

    const validCommissions = (commissions || []).filter((c: any) => c.status !== "reversed");
    const totalEarned = validCommissions.reduce((acc: number, c: any) => acc + Number(c.commission_amount || 0), 0);
    const grossSales = validCommissions.reduce((acc: number, c: any) => acc + Number(c.net_paid_amount || 0), 0);
    const totalWithdrawn = (payouts || [])
      .filter((p: any) => p.status === "completed")
      .reduce((acc: number, p: any) => acc + Number(p.amount || 0), 0);
    const unpaidBalance = Math.max(0, totalEarned - totalWithdrawn);

    return {
      schemaReady: true,
      profile,
      stats: {
        clicks: clicksCount || 0,
        conversions: validCommissions.length,
        grossSales,
        totalEarned,
        totalWithdrawn,
        unpaidBalance,
      },
      commissions: commissions || [],
      payouts: payouts || [],
    };
  });

export const updateInfluencerPayoutSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({
      phone: z.string().max(30).optional(),
      social_handle: z.string().min(2).max(120).optional(),
      platform: z.enum(["instagram", "youtube", "telegram", "linkedin", "other"]).optional(),
      preferred_payout_method: z.enum(["upi", "bank"]),
      payout_details: PayoutDetailsSchema,
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const serviceClient = getServiceSupabaseClient();
    const { data: updated, error } = await serviceClient
      .from("influencer_profiles")
      .update({
        phone: data.phone?.trim() || null,
        ...(data.social_handle ? { social_handle: data.social_handle.trim() } : {}),
        ...(data.platform ? { platform: data.platform } : {}),
        preferred_payout_method: data.preferred_payout_method,
        payout_details: data.payout_details,
        updated_at: new Date().toISOString(),
      })
      .eq("user_id", context.userId)
      .select()
      .single();

    if (error) throw new Error(error.message);
    return { profile: updated };
  });

export const completePrebuiltProjectPurchase = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({
      projectSlug: z.string().min(1).max(200),
      razorpayPaymentId: z.string().min(1).max(200),
      razorpayOrderId: z.string().max(200).optional().nullable(),
      razorpaySignature: z.string().max(300).optional().nullable(),
      couponCode: z.string().max(40).optional().nullable(),
      referralCode: z.string().max(40).optional().nullable(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const serviceClient = getServiceSupabaseClient();
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (keySecret && data.razorpayOrderId && data.razorpaySignature) {
      const ok = await verifyRazorpayHmac(
        data.razorpayOrderId,
        data.razorpayPaymentId,
        data.razorpaySignature,
        keySecret,
      );
      if (!ok) {
        throw new Error("Razorpay payment signature verification failed.");
      }
    }

    const { data: project, error: projErr } = await serviceClient
      .from("library_projects")
      .select("*")
      .eq("slug", data.projectSlug)
      .single();

    if (projErr || !project) {
      throw new Error("Library project not found.");
    }

    const grossAmount = Math.max(0, Number(project.price) || 0);
    const preferredCode = normalizeReferralCode(data.couponCode || data.referralCode || "");

    let appliedCoupon: any = null;
    let attributedInfluencer: any = null;

    if (preferredCode) {
      const { data: couponRow } = await serviceClient
        .from("coupons")
        .select("*")
        .eq("code", preferredCode)
        .eq("active", true)
        .maybeSingle();

      if (couponRow) {
        appliedCoupon = couponRow;
        if (couponRow.influencer_id) {
          const { data: infRow } = await serviceClient
            .from("influencer_profiles")
            .select("*")
            .eq("id", couponRow.influencer_id)
            .eq("status", "active")
            .maybeSingle();
          attributedInfluencer = infRow || null;
        }
      } else {
        // Fallback: check if referral code matches an active influencer directly
        const { data: infRow, error: infErr } = await serviceClient
          .from("influencer_profiles")
          .select("*")
          .eq("referral_code", preferredCode)
          .eq("status", "active")
          .maybeSingle();
        if (!infErr && infRow) {
          attributedInfluencer = infRow;
        }
      }
    }

    const { finalPrice: netPaidAmount, discountAmount } = appliedCoupon
      ? computeDiscountedPrice(grossAmount, appliedCoupon.discount_type, appliedCoupon.discount_value)
      : { finalPrice: grossAmount, discountAmount: 0 };

    // Idempotent check against billing_transactions by payment_id
    const { data: existingTx } = await serviceClient
      .from("billing_transactions")
      .select("id")
      .eq("payment_id", data.razorpayPaymentId)
      .maybeSingle();

    if (!existingTx) {
      const { error: userProjErr } = await serviceClient.from("projects").insert({
        user_id: context.userId,
        title: project.title,
        description: project.description,
        source: "purchased",
        code: project.zip_url || "",
        status: "completed",
      });
      if (userProjErr) throw new Error(userProjErr.message);

      const { error: txErr } = await serviceClient.from("billing_transactions").insert({
        user_id: context.userId,
        invoice_no: `INV-${Date.now().toString().slice(-6)}`,
        item_name: appliedCoupon
          ? `Library: ${project.title} (Coupon: ${appliedCoupon.code})`
          : attributedInfluencer
            ? `Library: ${project.title} (Ref: ${attributedInfluencer.referral_code})`
            : `Library: ${project.title}`,
        amount: netPaidAmount,
        payment_id: data.razorpayPaymentId,
        status: "Paid",
      });
      if (txErr) throw new Error(txErr.message);
    }

    let referralCredited = false;
    if (attributedInfluencer && netPaidAmount > 0) {
      const { data: buyerRes } = await serviceClient.auth.admin.getUserById(context.userId);
      const buyerEmail = (buyerRes?.user?.email || "").trim().toLowerCase();
      const infEmail = (attributedInfluencer.email || "").trim().toLowerCase();
      const isSelfReferral =
        attributedInfluencer.user_id === context.userId || (buyerEmail && infEmail && buyerEmail === infEmail);

      if (!isSelfReferral) {
        const isContributorProject = Boolean((project as any).contributor_id);
        const { rate, commissionAmount } = computeInfluencerCommission(netPaidAmount, isContributorProject);

        const { error: commErr } = await serviceClient.from("referral_commissions").insert({
          influencer_id: attributedInfluencer.id,
          order_user_id: context.userId,
          project_id: project.id,
          project_slug: project.slug,
          project_title: project.title,
          razorpay_payment_id: data.razorpayPaymentId,
          coupon_code: appliedCoupon?.code || attributedInfluencer.referral_code,
          gross_amount: grossAmount,
          discount_amount: discountAmount,
          net_paid_amount: netPaidAmount,
          commission_rate: rate,
          commission_amount: commissionAmount,
          is_contributor_project: isContributorProject,
          status: "credited",
        });

        if (!commErr) {
          referralCredited = true;
        } else if (!isMissingSchemaError(commErr) && !String(commErr.message || "").includes("duplicate")) {
          console.warn("Failed to insert referral commission:", commErr.message);
        }
      }
    }

    return {
      success: true,
      netPaidAmount,
      discountAmount,
      referralCredited,
    };
  });

export const listInfluencersWithStats = createServerFn({ method: "GET" })
  .validator((d: unknown) => AdminTokenSchema.parse(d))
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();

    const { data: profiles, error: profErr } = await serviceClient
      .from("influencer_profiles")
      .select("*")
      .order("created_at", { ascending: false });

    if (profErr) {
      if (isMissingSchemaError(profErr)) {
        return {
          schemaReady: false,
          influencers: [],
          summary: {
            totalInfluencers: 0,
            totalClicks: 0,
            totalConversions: 0,
            totalEarnings: 0,
            totalDisbursed: 0,
            pendingWeeklySettlement: 0,
          },
        };
      }
      throw new Error(profErr.message);
    }

    const [{ data: clicks }, { data: commissions }, { data: payouts }] = await Promise.all([
      serviceClient.from("referral_clicks").select("influencer_id"),
      serviceClient.from("referral_commissions").select("*").order("created_at", { ascending: false }),
      serviceClient.from("influencer_payouts").select("*").order("created_at", { ascending: false }),
    ]);

    const clickCountMap = new Map<string, number>();
    for (const c of clicks || []) {
      clickCountMap.set(c.influencer_id, (clickCountMap.get(c.influencer_id) || 0) + 1);
    }

    const influencersList = (profiles || []).map((ip: any) => {
      const myCommissions = (commissions || []).filter((c: any) => c.influencer_id === ip.id);
      const validCommissions = myCommissions.filter((c: any) => c.status !== "reversed");
      const myPayouts = (payouts || []).filter((p: any) => p.influencer_id === ip.id);
      const totalEarned = validCommissions.reduce((acc: number, c: any) => acc + Number(c.commission_amount || 0), 0);
      const grossSales = validCommissions.reduce((acc: number, c: any) => acc + Number(c.net_paid_amount || 0), 0);
      const totalWithdrawn = myPayouts
        .filter((p: any) => p.status === "completed")
        .reduce((acc: number, p: any) => acc + Number(p.amount || 0), 0);

      return {
        ...ip,
        clicks: clickCountMap.get(ip.id) || 0,
        conversions: validCommissions.length,
        gross_sales: grossSales,
        lifetime_earnings: totalEarned,
        total_withdrawn: totalWithdrawn,
        unpaid_balance: Math.max(0, totalEarned - totalWithdrawn),
        commissions: myCommissions,
        payouts: myPayouts,
      };
    });

    return {
      schemaReady: true,
      influencers: influencersList,
      summary: {
        totalInfluencers: influencersList.length,
        totalClicks: influencersList.reduce((acc, i) => acc + i.clicks, 0),
        totalConversions: influencersList.reduce((acc, i) => acc + i.conversions, 0),
        totalEarnings: influencersList.reduce((acc, i) => acc + i.lifetime_earnings, 0),
        totalDisbursed: influencersList.reduce((acc, i) => acc + i.total_withdrawn, 0),
        pendingWeeklySettlement: influencersList.reduce((acc, i) => acc + i.unpaid_balance, 0),
      },
    };
  });

export const toggleInfluencerStatus = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    AdminTokenSchema.extend({
      influencerId: z.string().uuid(),
      status: z.enum(["active", "suspended"]),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();
    const { data: updated, error } = await serviceClient
      .from("influencer_profiles")
      .update({ status: data.status, updated_at: new Date().toISOString() })
      .eq("id", data.influencerId)
      .select()
      .single();

    if (error) throw new Error(error.message);

    // Sync linked coupon active state
    await serviceClient
      .from("coupons")
      .update({ active: data.status === "active" })
      .eq("influencer_id", data.influencerId);

    return { profile: updated };
  });

export const recordInfluencerPayout = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    AdminTokenSchema.extend({
      influencer_id: z.string().uuid(),
      amount: z.number().positive(),
      payout_method: z.enum(["upi", "bank"]),
      payout_details: z.record(z.any()),
      utr_reference: z.string().min(1),
      notes: z.string().optional(),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();
    const { data: payout, error: pError } = await serviceClient
      .from("influencer_payouts")
      .insert({
        influencer_id: data.influencer_id,
        amount: data.amount,
        payout_method: data.payout_method,
        payout_details: data.payout_details,
        utr_reference: data.utr_reference.trim(),
        notes: data.notes?.trim() || "Weekly partner referral payout",
        status: "completed",
        processed_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (pError) throw new Error("Failed to record partner payout: " + pError.message);

    const { data: existingProfile } = await serviceClient
      .from("influencer_profiles")
      .select("total_withdrawn")
      .eq("id", data.influencer_id)
      .maybeSingle();

    await serviceClient
      .from("influencer_profiles")
      .update({
        total_withdrawn: (Number(existingProfile?.total_withdrawn) || 0) + data.amount,
        updated_at: new Date().toISOString(),
      })
      .eq("id", data.influencer_id);

    return { success: true, payout };
  });

// =====================================================================
// Protected Admin Library, Approvals, Blogs & Coupons Server Mutations
// =====================================================================

export const adminListLibraryProjects = createServerFn({ method: "GET" })
  .validator((d: unknown) => AdminTokenSchema.parse(d))
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();
    const { data: rows, error } = await serviceClient
      .from("library_projects")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return rows || [];
  });

export const adminSaveLibraryProject = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    AdminTokenSchema.extend({
      id: z.string().uuid().optional(),
      payload: z.object({
        slug: z.string().min(1).max(200),
        title: z.string().min(1).max(300),
        description: z.string().max(20000),
        long_description: z.string().max(200000).optional(),
        price: z.number().nonnegative(),
        category: z.string().min(1).max(120),
        thumbnail: z.string().max(2000),
        screenshots: z.array(z.string()).default([]),
        youtube_id: z.string().max(200).optional(),
        tech: z.array(z.string()).default([]),
        zip_url: z.string().max(2000).optional(),
        faqs: z.array(z.any()).default([]),
      }),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();
    const cleanPayload = {
      ...data.payload,
      description: sanitizeHtml(data.payload.description || ""),
      long_description: sanitizeHtml(data.payload.long_description || ""),
    };
    if (data.id) {
      const { error } = await serviceClient.from("library_projects").update(cleanPayload).eq("id", data.id);
      if (error) throw new Error(error.message);
    } else {
      const { error } = await serviceClient.from("library_projects").insert([cleanPayload]);
      if (error) throw new Error(error.message);
    }
    return { success: true };
  });

export const adminDeleteLibraryProject = createServerFn({ method: "POST" })
  .validator((d: unknown) => AdminTokenSchema.extend({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();
    const { error } = await serviceClient.from("library_projects").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { success: true };
  });

export const adminUpdateApprovalStatus = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    AdminTokenSchema.extend({
      id: z.string().uuid(),
      action: z.enum(["approve", "reject"]),
      rejection_reason: z.string().max(1000).optional().nullable(),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();
    const updatePayload =
      data.action === "approve"
        ? {
            status: "published",
            is_approved: true,
            rejection_reason: null,
            updated_at: new Date().toISOString(),
          }
        : {
            status: "rejected",
            is_approved: false,
            rejection_reason: data.rejection_reason || "Project requirements not fully met.",
            updated_at: new Date().toISOString(),
          };
    const { error } = await serviceClient.from("library_projects").update(updatePayload).eq("id", data.id);
    if (error) throw new Error(error.message);
    return { success: true };
  });

export const adminListBlogPosts = createServerFn({ method: "GET" })
  .validator((d: unknown) => AdminTokenSchema.parse(d))
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();
    const { data: rows, error } = await serviceClient
      .from("blog_posts")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return rows || [];
  });

export const adminSaveBlogPost = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    AdminTokenSchema.extend({
      id: z.string().uuid().optional(),
      payload: z.object({
        slug: z.string().min(1).max(200),
        title: z.string().min(1).max(300),
        content: z.string().min(1).max(200000),
        thumbnail: z.string().max(2000),
        category: z.string().max(120),
      }),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();
    const cleanPayload = {
      ...data.payload,
      content: sanitizeHtml(data.payload.content || ""),
    };
    if (data.id) {
      const { error } = await serviceClient.from("blog_posts").update(cleanPayload).eq("id", data.id);
      if (error) throw new Error(error.message);
    } else {
      const { error } = await serviceClient.from("blog_posts").insert([cleanPayload]);
      if (error) throw new Error(error.message);
    }
    return { success: true };
  });

export const adminDeleteBlogPost = createServerFn({ method: "POST" })
  .validator((d: unknown) => AdminTokenSchema.extend({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();
    const { error } = await serviceClient.from("blog_posts").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { success: true };
  });

export const adminListCoupons = createServerFn({ method: "GET" })
  .validator((d: unknown) => AdminTokenSchema.parse(d))
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();
    const { data: rows, error } = await serviceClient
      .from("coupons")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return rows || [];
  });

export const adminCreateCoupon = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    AdminTokenSchema.extend({
      code: z.string().min(2).max(40),
      discount_type: z.enum(["percentage", "fixed"]),
      discount_value: z.number().positive(),
      active: z.boolean(),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();
    const { error } = await serviceClient.from("coupons").insert({
      code: data.code.trim().toUpperCase(),
      discount_type: data.discount_type,
      discount_value: data.discount_value,
      active: data.active,
    });
    if (error) throw new Error(error.message);
    return { success: true };
  });

export const adminDeleteCoupon = createServerFn({ method: "POST" })
  .validator((d: unknown) => AdminTokenSchema.extend({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data }) => {
    await requireValidAdminToken(data.adminToken);
    const serviceClient = getServiceSupabaseClient();
    const { error } = await serviceClient.from("coupons").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { success: true };
  });

// =====================================================================
// Safe Read-Only Project Showcase Preview Functions
// =====================================================================

const SAFE_SLUG_REGEX = /^[a-zA-Z0-9_-]{2,160}$/;
const PREVIEW_CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'self\' \'unsafe-inline\' \'unsafe-eval\' data: blob:; img-src * data: blob:; style-src * \'unsafe-inline\'; font-src * data:; connect-src \'none\'; form-action \'none\';">';

function enforcePreviewCsp(html: string): string {
  if (!html) return "";
  if (html.includes('http-equiv="Content-Security-Policy"')) return html;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => `${m}\n  ${PREVIEW_CSP_META}`);
  }
  return `${PREVIEW_CSP_META}\n${html}`;
}

export const getProjectShowcaseAvailability = createServerFn({ method: "GET" })
  .validator((d: unknown) => z.object({ slug: z.string().min(1).max(180) }).parse(d))
  .handler(async ({ data }) => {
    const slug = data.slug.trim();
    if (!SAFE_SLUG_REGEX.test(slug)) return { available: false };

    try {
      const serviceClient = getServiceSupabaseClient();
      const targetName = `${slug}-showcase.html`;
      const { data: files, error } = await serviceClient.storage
        .from("uploads")
        .list("previews", { limit: 10, search: targetName });

      if (!error && Array.isArray(files) && files.some((f) => f.name === targetName)) {
        return { available: true };
      }
      return { available: false };
    } catch {
      return { available: false };
    }
  });

export const getProjectShowcasePreview = createServerFn({ method: "GET" })
  .validator((d: unknown) => z.object({ slug: z.string().min(1).max(180) }).parse(d))
  .handler(async ({ data }) => {
    const slug = data.slug.trim();
    if (!SAFE_SLUG_REGEX.test(slug)) {
      return { available: false, html: null };
    }

    try {
      const serviceClient = getServiceSupabaseClient();
      const storagePath = `previews/${slug}-showcase.html`;
      const { data: blob, error } = await serviceClient.storage.from("uploads").download(storagePath);

      if (error || !blob) {
        return { available: false, html: null };
      }

      const rawHtml = await blob.text();
      if (!rawHtml || rawHtml.length < 50) {
        return { available: false, html: null };
      }

      return {
        available: true,
        html: enforcePreviewCsp(rawHtml),
      };
    } catch {
      return { available: false, html: null };
    }
  });
