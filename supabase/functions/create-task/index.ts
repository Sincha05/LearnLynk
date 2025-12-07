import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.38.4";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

console.log("DEBUG SUPABASE_URL:", Deno.env.get("SUPABASE_URL"));
console.log("DEBUG SERVICE_ROLE_KEY:", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ? "LOADED" : "MISSING");

console.log("FUNCTION BOOTED");


// Supabase client (service role bypasses RLS)
const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

serve(async (req: Request) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405 });
  }

  try {
    const body = await req.json();
    const { application_id, task_type, due_at } = body;

    // Validate fields
    if (!application_id || !task_type || !due_at) {
      return new Response(JSON.stringify({ error: "Missing fields" }), { status: 400 });
    }

    const allowed = ["call", "email", "review"];
    if (!allowed.includes(task_type)) {
      return new Response(JSON.stringify({ error: "Invalid task type" }), { status: 400 });
    }

    const due = new Date(due_at);
    if (isNaN(due.getTime()) || due <= new Date()) {
      return new Response(JSON.stringify({ error: "due_at must be a future date" }), { status: 400 });
    }

    // Verify application exists + get tenant_id
    const { data: app, error: appErr } = await supabase
      .from("applications")
      .select("id, tenant_id")
      .eq("id", application_id)
      .single();

    if (appErr || !app) {
      return new Response(JSON.stringify({ error: "Application not found" }), { status: 400 });
    }

    const tenant_id = app.tenant_id;

    // Insert new task
    const { data: newTask, error: taskErr } = await supabase
      .from("tasks")
      .insert({
        tenant_id,
        related_id: application_id,
        type: task_type,
        title: `New ${task_type} task`,
        due_at: due.toISOString()
      })
      .select("id")
      .single();

    if (taskErr) {
      console.error(taskErr);
      return new Response(JSON.stringify({ error: "Failed to create task" }), { status: 500 });
    }

    // Broadcast event
    await fetch(`${SUPABASE_URL}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      },
      body: JSON.stringify({
        messages: [
          {
            topic: `tasks:${tenant_id}`,
            event: "task.created",
            payload: {
              task_id: newTask.id,
              application_id,
              type: task_type,
              due_at,
            }
          }
        ]
      })
    });

    return new Response(JSON.stringify({ success: true, task_id: newTask.id }), { status: 200 });

  } catch (err) {
    console.error(err);
    return new Response(JSON.stringify({ error: "Server error" }), { status: 500 });
  }
});
