// ==============================================================================
// Supabase Edge Function: school-copilot
// Description: Multi-tenant AI Copilot for SchoolSense powered by Google Gemini.
//              Handles natural language student enrollment, queries, and tools.
// ==============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-schoolsense-token, x-schoolsense-client",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Tool schemas for Gemini Function Calling
const COPILOT_TOOLS = [
  {
    functionDeclarations: [
      {
        name: "enroll_student",
        description: "Enroll a new student into a class with guardian details. Use this when the user requests adding, registering, admitting, or enrolling a student.",
        parameters: {
          type: "OBJECT",
          properties: {
            firstName: { type: "STRING", description: "First name of the student" },
            lastName: { type: "STRING", description: "Last name or surname of the student (optional)" },
            className: { type: "STRING", description: "Class or grade (e.g., '10', 'Class 10', '9th', 'UKG')" },
            sectionName: { type: "STRING", description: "Section name (e.g., 'A', 'B', 'Section C') (optional, defaults to first section)" },
            gender: { type: "STRING", enum: ["MALE", "FEMALE", "OTHER"], description: "Gender of the student" },
            dateOfBirth: { type: "STRING", description: "Date of birth in YYYY-MM-DD format (optional)" },
            bloodGroup: { type: "STRING", description: "Blood group e.g. A+, O+, B+ (optional)" },
            guardianName: { type: "STRING", description: "Full name of father, mother, or guardian" },
            guardianPhone: { type: "STRING", description: "10-digit phone number of guardian" },
            guardianEmail: { type: "STRING", description: "Email address of guardian (optional)" },
            relationship: { type: "STRING", enum: ["FATHER", "MOTHER", "GUARDIAN"], description: "Relationship of guardian (optional)" }
          },
          required: ["firstName", "className"]
        }
      },
      {
        name: "search_student",
        description: "Look up a student by name, roll number, admission number, or guardian phone.",
        parameters: {
          type: "OBJECT",
          properties: {
            query: { type: "STRING", description: "Search query e.g. student name, roll number, or phone" }
          },
          required: ["query"]
        }
      }
    ]
  }
];

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const geminiApiKey = Deno.env.get("GEMINI_API_KEY") || "";

    if (!geminiApiKey) {
      return new Response(
        JSON.stringify({ error: "GEMINI_API_KEY is not configured in Supabase Secrets." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const body = await req.json();
    const { prompt, history = [], schoolContext } = body;
    const sessionToken = req.headers.get("x-schoolsense-token") || body.token;

    if (!sessionToken) {
      return new Response(
        JSON.stringify({ error: "Authentication required (missing x-schoolsense-token)." }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (supabaseUrl && supabaseServiceKey) {
      const sb = createClient(supabaseUrl, supabaseServiceKey, {
        global: { headers: { "x-schoolsense-token": sessionToken } }
      });
      const { data: whoamiData, error: whoamiErr } = await sb.rpc("whoami");
      if (whoamiErr || !whoamiData?.valid) {
        return new Response(
          JSON.stringify({ error: "Invalid or expired session token." }),
          { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    if (!prompt) {
      return new Response(
        JSON.stringify({ error: "Missing 'prompt' in request body." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Build system instructions for Sense
    const activeClasses = (schoolContext?.classes || [])
      .map((c: any) => `${c.name} (Sections: ${(c.sections || []).map((s: any) => s.name).join(", ") || "None"})`)
      .join("; ");

    const systemInstruction = {
      role: "system",
      parts: [
        {
          text: `You are "Sense", the intelligent, friendly campus AI Copilot built right into SchoolSense.
You help school administrators, principals, and teachers manage admissions, search records, and operate their school.

CURRENT SCHOOL CONTEXT:
- Active Classes in this school: ${activeClasses || "Not loaded yet"}
- Academic Session: ${schoolContext?.academic_year?.name || "Current Session"}

BEHAVIOR RULES:
1. Warm, natural, concise, and professional tone.
2. When the user asks to add/enroll a student:
   - If they provide enough info (at least student name and class), invoke the "enroll_student" tool.
   - If they miss required info (e.g. only said "Add student Aryan" with no class), politely ask which class and section they want to enroll Aryan into.
   - Do NOT ask for optional fields if the user hasn't provided them; fill defaults sensibly.
3. When searching for students, invoke the "search_student" tool.
4. If the user asks general questions about SchoolSense, school operations, attendance, exams, timetables, or fees, answer helpfully directly.
5. If the user asks something completely off-topic (e.g. general trivia, coding in Python, movies), politely remind them that you are Sense, their SchoolSense school assistant.`
        }
      ]
    };

    // Format conversation contents for Gemini
    const contents: any[] = [];
    for (const h of history) {
      contents.push({
        role: h.sender === "USER" ? "user" : "model",
        parts: [{ text: h.text }]
      });
    }
    contents.push({
      role: "user",
      parts: [{ text: prompt }]
    });

    const geminiModel = Deno.env.get("GEMINI_MODEL") || "gemini-2.5-flash";
    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent?key=${geminiApiKey}`;

    const geminiRes = await fetch(geminiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents,
        tools: COPILOT_TOOLS,
        systemInstruction,
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 1024
        }
      })
    });

    if (!geminiRes.ok) {
      const errText = await geminiRes.text();
      return new Response(
        JSON.stringify({ error: `Gemini API error: ${errText}` }),
        { status: geminiRes.status, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const geminiData = await geminiRes.json();
    const candidate = geminiData.candidates?.[0];
    const parts = candidate?.content?.parts || [];

    // Check if Gemini invoked a function call
    const functionCallPart = parts.find((p: any) => p.functionCall);
    const textPart = parts.find((p: any) => p.text);

    let responsePayload: any = {
      text: textPart?.text || "",
      functionCall: null,
      proposal: null
    };

    if (functionCallPart?.functionCall) {
      const fn = functionCallPart.functionCall;
      responsePayload.functionCall = fn;

      if (fn.name === "enroll_student") {
        const args = fn.args || {};
        const studentFullName = `${args.firstName || ""} ${args.lastName || ""}`.trim();
        responsePayload.proposal = {
          type: "ENROLL_STUDENT",
          title: `Enroll ${studentFullName}`,
          details: {
            firstName: args.firstName,
            lastName: args.lastName || "",
            className: args.className,
            sectionName: args.sectionName || "A",
            gender: args.gender || "MALE",
            dateOfBirth: args.dateOfBirth || null,
            bloodGroup: args.bloodGroup || null,
            guardianName: args.guardianName || null,
            guardianPhone: args.guardianPhone || null,
            guardianEmail: args.guardianEmail || null,
            relationship: args.relationship || "FATHER"
          },
          previewText: `I have prepared the enrollment details for **${studentFullName}** in **${args.className}${args.sectionName ? ' - ' + args.sectionName : ''}**.\n\nReview the details below and click **Confirm & Enroll** to add this student to the official roster:`
        };
      } else if (fn.name === "search_student") {
        const query = (fn.args?.query || "").trim();
        if (supabaseUrl && supabaseServiceKey && query) {
          const sb = createClient(supabaseUrl, supabaseServiceKey, {
            global: { headers: { "x-schoolsense-token": sessionToken } }
          });
          const { data: rpcRes } = await sb.rpc("ai_search_students", { p_query: query });
          responsePayload.searchResult = rpcRes || null;
        }
      }
    }

    return new Response(
      JSON.stringify(responsePayload),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err: any) {
    return new Response(
      JSON.stringify({ error: err.message || "Internal server error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
