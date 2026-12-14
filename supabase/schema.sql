-- The whole client store, idempotent: run it in the Supabase SQL editor on a
-- new project or an existing one (production and the separate test project
-- alike). Every statement is safe to re-run, except the column drops near the
-- end; see their note.
--
-- Access is service-role only: RLS is on and no policies exist, so nothing but
-- the server's SUPABASE_SERVICE_ROLE_KEY can read or write these tables.

-- One row = one project. The email is the person, and one person can hold
-- several projects (an engagement and a wedding, say), so the email index is
-- not unique. Capture matches on email + service to decide insert vs. update.
create table if not exists client_records (
  id uuid primary key default gen_random_uuid(),
  client_name text,
  email text not null,
  phone text,
  partner_name text,
  status text not null default 'new-inquiry',
  service_type text,
  package text,
  bundle_id uuid,
  bundle_label text,
  project_name text,
  source text default 'manual',
  event_date text,
  secondary_dates jsonb not null default '[]'::jsonb,
  locations jsonb not null default '[]'::jsonb,
  guest_count integer,
  budget text,
  plan_summary text,
  questionnaire_snapshot text,
  documents jsonb not null default '[]'::jsonb,
  inquiry_message text,
  referral text,
  status_history jsonb not null default '[]'::jsonb,
  collaborators jsonb not null default '[]'::jsonb,
  collaborator_emails text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Columns added after the table first shipped. `create table if not exists`
-- skips an existing table, so these bring an older one up to date.
alter table client_records add column if not exists bundle_id uuid;
alter table client_records add column if not exists bundle_label text;
alter table client_records add column if not exists project_name text;
alter table client_records add column if not exists collaborators jsonb not null default '[]'::jsonb;
alter table client_records add column if not exists collaborator_emails text[] not null default '{}';

-- An early version made the email index unique. Dropping and recreating it on
-- every run keeps it non-unique, and costs nothing at this table's size.
drop index if exists client_records_email_idx;
create index if not exists client_records_email_idx on client_records (lower(email));
create index if not exists client_records_bundle_idx on client_records (bundle_id);
-- Second-photographer access: which projects has this email been granted?
create index if not exists client_records_collab_emails_idx
  on client_records using gin (collaborator_emails);

alter table client_records enable row level security;

-- Reviewed portfolio alt text, overlaid on the import-generated baseline at
-- render. Optional: galleries fall back to the manifest alt without it.
create table if not exists portfolio_image_alt (
  src text primary key,
  alt text not null,
  updated_at timestamptz not null default now()
);
alter table portfolio_image_alt enable row level security;

-- Every message to or from a client, one thread per project: emails the site
-- sends, delivery events, replies received through the reply address, and
-- messages posted in the client portal.
create table if not exists client_messages (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references client_records (id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  channel text not null default 'email' check (channel in ('email', 'portal')),
  -- compose | update | confirmation | relay | reply | portal | imported | inquiry | direct | gmail
  kind text not null,
  from_addr text,
  to_addr text,
  subject text,
  body_text text,
  resend_id text unique,
  message_id text,
  in_reply_to text,
  idempotency_key text unique,
  -- sent | delivered | delayed | bounced | complained | failed | received |
  -- unverified | dropped
  status text not null default 'sent',
  status_detail text,
  attachments jsonb not null default '[]'::jsonb,
  sent_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists client_messages_project_idx
  on client_messages (project_id, sent_at);
alter table client_messages enable row level security;

-- The secret in each project's reply address (reply+<token>@...). One per
-- project, so a reply to an old message still lands on the right thread.
alter table client_records add column if not exists reply_token text;
create unique index if not exists client_records_reply_token_idx
  on client_records (reply_token);

-- Small key/value settings the site keeps for itself (the AI model choice,
-- the last known state of each automation, the day a daily email went).
create table if not exists app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table app_settings enable row level security;

-- Follow-ups, the date hold and how the client will pay. One next follow-up
-- per project; the hold is the day a held date opens again.
alter table client_records add column if not exists follow_up_at date;
alter table client_records add column if not exists follow_up_note text;
alter table client_records add column if not exists hold_until date;
-- square | cash | zelle | venmo | apple-pay
alter table client_records add column if not exists payment_method text;
create index if not exists client_records_follow_up_idx
  on client_records (follow_up_at) where follow_up_at is not null;

-- Links and files on a project (the documents array) change through these
-- functions, one statement each, so two saves at once can't overwrite each
-- other the way read-then-write would. Entries are matched by their id.
create or replace function add_document(p_id uuid, p_doc jsonb)
returns void language sql as $$
  update client_records
  set documents = documents || jsonb_build_array(p_doc), updated_at = now()
  where id = p_id
$$;

-- Removing an entry answers with the entry it removed, read by the same
-- statement that removes it, or null when the project doesn't list it, so of
-- two removals of one entry at once only one gets it back. Dropped first: an
-- earlier version returned nothing, and a function's return type can't be
-- changed in place.
drop function if exists remove_document(uuid, text);
create function remove_document(p_id uuid, p_doc_id text) returns jsonb language sql as $$
  with target as (
    select (select d from jsonb_array_elements(r.documents) d where d->>'id' = p_doc_id limit 1) as entry
    from client_records r where r.id = p_id),
  changed as (
    update client_records
    set documents = coalesce((select jsonb_agg(d order by ord)
                              from jsonb_array_elements(documents) with ordinality as t(d, ord)
                              where d->>'id' is distinct from p_doc_id), '[]'::jsonb),
        updated_at = now()
    where id = p_id and documents @> jsonb_build_array(jsonb_build_object('id', p_doc_id))
    returning id)
  select target.entry from target, changed
$$;

-- Merges p_patch into one entry; a null in the patch clears that key.
create or replace function patch_document(p_id uuid, p_doc_id text, p_patch jsonb)
returns void language sql as $$
  update client_records
  set documents = coalesce(
        (select jsonb_agg(
           case when d->>'id' = p_doc_id then jsonb_strip_nulls(d || p_patch) else d end
           order by ord)
         from jsonb_array_elements(documents) with ordinality as t(d, ord)),
        '[]'::jsonb),
      updated_at = now()
  where id = p_id
$$;

revoke execute on function add_document(uuid, jsonb) from public, anon, authenticated;
revoke execute on function remove_document(uuid, text) from public, anon, authenticated;
revoke execute on function patch_document(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function add_document(uuid, jsonb) to service_role;
grant execute on function remove_document(uuid, text) to service_role;
grant execute on function patch_document(uuid, text, jsonb) to service_role;

-- Entries saved before ids existed get one. The release before this one keeps
-- adding entries without an id until the new one is live, so this file is run
-- once more right after that deploy.
update client_records r
set documents = (
  select jsonb_agg(
    case when d ? 'id' then d
         else d || jsonb_build_object('id', gen_random_uuid()::text) end
    order by ord)
  from jsonb_array_elements(r.documents) with ordinality as t(d, ord))
where jsonb_typeof(r.documents) = 'array'
  and exists (
    select 1 from jsonb_array_elements(r.documents) d where not (d ? 'id'));

-- Tell the API layer about the new columns and functions straight away.
notify pgrst, 'reload schema';

-- What the AI tools worked out for a project (the inquiry assessment, the
-- shoot brief), saved so the project page shows it without asking again. Keyed
-- by kind; each entry carries its result and when it was made. Owner-only,
-- like the rest of the row.
alter table client_records add column if not exists ai_results jsonb not null default '{}'::jsonb;

-- Saves one kind without touching the others, so two saves at once can't
-- overwrite each other. Doesn't change updated_at: an assessment isn't an edit
-- to the project.
create or replace function save_ai_result(p_id uuid, p_kind text, p_result jsonb)
returns void language sql as $$
  update client_records
  set ai_results = jsonb_set(coalesce(ai_results, '{}'::jsonb), array[p_kind], p_result)
  where id = p_id
$$;
revoke execute on function save_ai_result(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function save_ai_result(uuid, text, jsonb) to service_role;

notify pgrst, 'reload schema';

-- Notes from calls with the client, keyed by call ("discovery"): the answers
-- typed under each question of the guide, free notes, and the summary written
-- after the call. Owner-only, like the rest of the row.
alter table client_records add column if not exists calls jsonb not null default '{}'::jsonb;

-- Merges a patch into one call: the answers and the questions they were typed
-- under key by key, the held time kept once set, everything else replaced, so
-- two autosaves landing together each keep what they wrote. With p_base (the
-- savedAt the patch was typed against, '' for never saved) it lands only if
-- nothing was saved since, or if the last save came from the same copy
-- (p_writer, matched against the savedBy the patch stamps) and this one isn't
-- earlier in its order (p_seq, against savedSeq): a retry of a save whose
-- reply was lost is that copy's own, the same save arriving twice still
-- lands, a first try landing after its own retry is refused, and a copy left
-- open elsewhere can't overwrite newer notes.
-- Answers {conflict}, or {held, status}: whether the call was already marked
-- held, and the project's status. Null for no such project. Doesn't change
-- updated_at: notes aren't an edit to the project.
drop function if exists merge_call(uuid, text, jsonb);
drop function if exists merge_call(uuid, text, jsonb, text);
drop function if exists merge_call(uuid, text, jsonb, text, text);
create or replace function merge_call(
  p_id uuid,
  p_call text,
  p_patch jsonb,
  p_base text default null,
  p_writer text default null,
  p_seq int default null
)
returns jsonb language plpgsql as $$
declare
  prev jsonb;
  cur_status text;
begin
  select coalesce(calls->p_call, '{}'::jsonb), status into prev, cur_status
  from client_records where id = p_id for update;
  if not found then
    return null;
  end if;
  if p_base is not null
     and coalesce(prev->>'savedAt', '') <> p_base
     and (p_writer is null
          or p_seq is null
          or coalesce(prev->>'savedBy', '') <> p_writer
          or p_seq < coalesce((prev->>'savedSeq')::int, 0)) then
    return jsonb_build_object('conflict', true);
  end if;
  update client_records
  set calls = jsonb_set(
    coalesce(calls, '{}'::jsonb),
    array[p_call],
    prev
      || (p_patch - 'answers' - 'asked' - 'heldAt')
      || jsonb_build_object(
           'answers', coalesce(prev->'answers', '{}'::jsonb) || coalesce(p_patch->'answers', '{}'::jsonb),
           'asked', coalesce(prev->'asked', '{}'::jsonb) || coalesce(p_patch->'asked', '{}'::jsonb))
      || case
           when prev ? 'heldAt' or not p_patch ? 'heldAt' then '{}'::jsonb
           else jsonb_build_object('heldAt', p_patch->'heldAt')
         end)
  where id = p_id;
  return jsonb_build_object('conflict', false, 'held', prev ? 'heldAt', 'status', cur_status);
end
$$;
revoke execute on function merge_call(uuid, text, jsonb, text, text, int) from public, anon, authenticated;
grant execute on function merge_call(uuid, text, jsonb, text, text, int) to service_role;

notify pgrst, 'reload schema';

-- The Today list on the projects board: what the owner has marked handled, or
-- snoozed until a day, keyed by the row (the rule and what set it off, so the
-- same rule firing for something new shows again). Owner-only.
alter table client_records add column if not exists today_dismissed jsonb not null default '{}'::jsonb;

-- Marks one row: "handled", or a calendar day it stays hidden until. Doesn't
-- change updated_at: dismissing a reminder isn't an edit to the project.
create or replace function dismiss_today(p_id uuid, p_key text, p_value text)
returns void language sql as $$
  update client_records
  set today_dismissed = jsonb_set(coalesce(today_dismissed, '{}'::jsonb), array[p_key], to_jsonb(p_value))
  where id = p_id
$$;
revoke execute on function dismiss_today(uuid, text, text) from public, anon, authenticated;
grant execute on function dismiss_today(uuid, text, text) to service_role;

notify pgrst, 'reload schema';

-- The pipeline template an email was sent from, when there was one, so the
-- project page knows which steps are done (the week-of email, the sneak peek).
alter table client_messages add column if not exists template text;

-- Whether an email Julian sent started as an AI draft. The drafter learns his
-- voice from his own sent mail, and leaves these out, so it never learns from
-- itself.
alter table client_messages add column if not exists ai_drafted boolean not null default false;

-- Mail to julian@ (filed by the Email Worker, src/app/api/email/direct) finds
-- its thread by the Message-IDs a reply names.
create index if not exists client_messages_message_id_idx
  on client_messages (message_id) where message_id is not null;

-- The email a project was started from (a hash of its Message-ID, else of the
-- raw message), so the same email handed over twice starts one project.
alter table client_records add column if not exists source_mail_id text;
create unique index if not exists client_records_source_mail_idx
  on client_records (source_mail_id) where source_mail_id is not null;

-- A new inquiry from an email to julian@ (createEmailInquiry in
-- src/lib/clients.ts), started only while the last 24 hours' count of them is
-- under the cap. The count and the insert run under one lock, so emails
-- arriving together can't all pass it. Returns the new project's id,
-- 'duplicate' when this email already started one, or 'inquiry-cap'.
create or replace function create_email_inquiry(
  p_email text, p_name text, p_message text, p_source_mail_id text, p_cap int
) returns text language plpgsql as $$
declare
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('email-inquiry-cap'));
  if exists (select 1 from client_records where source_mail_id = p_source_mail_id) then
    return 'duplicate';
  end if;
  if (select count(*) from client_records
      where source = 'email' and created_at >= now() - interval '24 hours') >= p_cap then
    return 'inquiry-cap';
  end if;
  insert into client_records (client_name, email, status, source, inquiry_message, source_mail_id, status_history)
  values (p_name, p_email, 'new-inquiry', 'email', p_message, p_source_mail_id,
    jsonb_build_array(jsonb_build_object(
      'status', 'new-inquiry',
      'changedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'note', 'Inquiry received by email')))
  returning id into v_id;
  return v_id::text;
end
$$;
revoke execute on function create_email_inquiry(text, text, text, text, int) from public, anon, authenticated;
grant execute on function create_email_inquiry(text, text, text, text, int) to service_role;
notify pgrst, 'reload schema';

-- The project's activity log (status_history): each move in the pipeline and
-- each note the owner adds, dated. Appends one entry in a single statement, so
-- a note added while something else writes the log isn't lost. Says whether
-- the project exists.
create or replace function add_activity(p_id uuid, p_entry jsonb)
returns boolean language sql as $$
  with changed as (
    update client_records
    set status_history = coalesce(status_history, '[]'::jsonb) || jsonb_build_array(p_entry),
        updated_at = now()
    where id = p_id
    returning 1
  )
  select exists (select 1 from changed)
$$;
revoke execute on function add_activity(uuid, jsonb) from public, anon, authenticated;
grant execute on function add_activity(uuid, jsonb) to service_role;

-- Moves a project to p_to, only while its status is still p_from (the status
-- it was read as), and adds p_entry to its activity log, in one statement, so
-- a note or another move landing at the same moment is kept. p_close also
-- clears the follow-up and the date hold, as closing a project does. Says
-- whether it moved.
create or replace function set_status(p_id uuid, p_from text, p_to text, p_entry jsonb, p_close boolean)
returns boolean language sql as $$
  with changed as (
    update client_records
    set status = p_to,
        status_history = coalesce(status_history, '[]'::jsonb) || jsonb_build_array(p_entry),
        follow_up_at = case when p_close then null else follow_up_at end,
        follow_up_note = case when p_close then null else follow_up_note end,
        hold_until = case when p_close then null else hold_until end,
        updated_at = now()
    where id = p_id and status is not distinct from p_from
    returning 1
  )
  select exists (select 1 from changed)
$$;
revoke execute on function set_status(uuid, text, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function set_status(uuid, text, text, jsonb, boolean) to service_role;

-- One conversation per project in both mailboxes. owner_message_id is the
-- email that stands for a message in Julian's Gmail when it isn't the message
-- itself: the alert about a client's reply or portal post, or his own
-- original behind a relay. owner_resend_id is that alert's Resend id until
-- its Message-ID arrives.
alter table client_messages add column if not exists owner_message_id text;
alter table client_messages add column if not exists owner_resend_id text;
create unique index if not exists client_messages_owner_resend_idx
  on client_messages (owner_resend_id) where owner_resend_id is not null;
create index if not exists client_messages_owner_message_id_idx
  on client_messages (owner_message_id) where owner_message_id is not null;

-- Who else an email named, beside To.
alter table client_messages add column if not exists cc_addr text;

-- Whether a received email's From line named one sender, decided when it
-- arrived, so confirming a held message never re-reads a stored value.
alter table client_messages add column if not exists single_sender boolean;

-- The cleaned HTML of a message: mail written in a mail client (Julian's
-- from Gmail, replies on reply+, mail to julian@), Compose sends, portal
-- posts and released relays. Allowlisted tags and links only (mail-html.ts),
-- drawn through React elements, never as raw HTML.
alter table client_messages add column if not exists body_html text;

-- Gmail hands Resend one email per recipient. A gmail row keeps every copy's
-- Resend id and Message-ID, so a delivery event or a reply finds it by any.
alter table client_messages add column if not exists copy_resend_ids text[] not null default '{}';
alter table client_messages add column if not exists copy_message_ids text[] not null default '{}';
create index if not exists client_messages_copy_resend_ids_idx
  on client_messages using gin (copy_resend_ids);
create index if not exists client_messages_copy_message_ids_idx
  on client_messages using gin (copy_message_ids);

-- A released held reply's relay carries the held copy's id as Julian's.
-- Runs once; later releases set it as they send.
update client_messages r
set owner_message_id = h.message_id
from client_messages h
where r.idempotency_key = 'release-' || h.id::text
  and h.direction = 'out' and h.kind = 'relay' and h.status = 'dropped'
  and h.message_id is not null and r.owner_message_id is null;

-- People on a project beside the client: the partner, who reads, writes and
-- signs in as the client does, and up to five addresses copied on its mail
-- (CC_MAX in src/lib/people-limits.ts), who get no portal access. Stored as
-- normalizeEmail writes them, so a plain equality finds a partner; no partner
-- is null, never ''.
alter table client_records add column if not exists partner_email text;
alter table client_records add column if not exists cc_emails text[] not null default '{}'
  check (cardinality(cc_emails) <= 5);
create index if not exists client_records_partner_email_idx
  on client_records (partner_email) where partner_email is not null;
create index if not exists client_records_cc_emails_idx
  on client_records using gin (cc_emails);

-- The Cc list changes through these, one statement each, so two saves at
-- once can't overwrite each other. Each answers the new list, or null when
-- nothing changed: already there, the list full, the address now the
-- client's or the partner's, or not on the list to remove.
create or replace function add_cc(p_id uuid, p_email text)
returns text[] language sql as $$
  update client_records
  set cc_emails = array_append(cc_emails, p_email), updated_at = now()
  where id = p_id
    and not (cc_emails @> array[p_email])
    and cardinality(cc_emails) < 5
    and partner_email is distinct from p_email
    and lower(trim(coalesce(email, ''))) <> p_email
  returning cc_emails
$$;
create or replace function remove_cc(p_id uuid, p_email text)
returns text[] language sql as $$
  update client_records
  set cc_emails = array_remove(cc_emails, p_email), updated_at = now()
  where id = p_id and cc_emails @> array[p_email]
  returning cc_emails
$$;
revoke execute on function add_cc(uuid, text) from public, anon, authenticated;
revoke execute on function remove_cc(uuid, text) from public, anon, authenticated;
grant execute on function add_cc(uuid, text) to service_role;
grant execute on function remove_cc(uuid, text) to service_role;

-- Questionnaire answers that came without the project's link onto a project
-- that already had answers: held for the owner to accept or discard
-- (src/lib/clients.ts). Read only by the owner's detail read, and the time
-- by the board's read for Today; the plan PDF is stored, not listed.
alter table client_records add column if not exists questionnaire_pending text;
alter table client_records add column if not exists questionnaire_pending_service text;
alter table client_records add column if not exists questionnaire_pending_at timestamptz;
alter table client_records add column if not exists questionnaire_pending_pdf text;

-- When the project's current questionnaire answers came in (for an accepted
-- held set, when it was held), for the thread's events. Older projects have
-- none. Every write of questionnaire_snapshot sets it, so this runs before
-- the code.
alter table client_records add column if not exists questionnaire_at timestamptz;

-- The plan summary as written in the editor: allowlisted HTML, cleaned on
-- the server (cleanWrittenHtml in src/lib/email/mail-html.ts). plan_summary
-- keeps the text derived from it, which prompts and the next step read. Only
-- the client's one-project read and the owner's detail read select it.
-- Saving the plan writes it, so this runs before the code: a save made
-- before it keeps the plan's text and drops its formatting.
alter table client_records add column if not exists plan_summary_html text;

-- Holds a set in one statement and answers the PDF of the set it replaced,
-- so the caller deletes it. No row back: no such project. The time is kept
-- to the millisecond, so the page can hand it back exactly.
create or replace function hold_answers(p_id uuid, p_snapshot text, p_service text, p_pdf text)
returns table (replaced_pdf text)
language sql as $$
  with old as (
    select questionnaire_pending_pdf as pdf from client_records where id = p_id for update
  )
  update client_records r set
    questionnaire_pending = p_snapshot,
    questionnaire_pending_service = p_service,
    questionnaire_pending_at = date_trunc('milliseconds', now()),
    questionnaire_pending_pdf = p_pdf,
    updated_at = now()
  from old
  where r.id = p_id
  returning old.pdf;
$$;

-- Claims the held set shown at p_at: clears it and answers what it held.
-- No row back: newer answers came in, or nothing is held.
create or replace function take_held_answers(p_id uuid, p_at timestamptz)
returns table (snapshot text, service text, pdf text)
language sql as $$
  with old as (
    select questionnaire_pending as s, questionnaire_pending_service as svc, questionnaire_pending_pdf as pdf
    from client_records where id = p_id and questionnaire_pending_at = p_at for update
  )
  update client_records r set
    questionnaire_pending = null,
    questionnaire_pending_service = null,
    questionnaire_pending_at = null,
    questionnaire_pending_pdf = null,
    updated_at = now()
  from old
  where r.id = p_id
  returning old.s, old.svc, old.pdf;
$$;
revoke execute on function hold_answers(uuid, text, text, text) from public, anon, authenticated;
grant execute on function hold_answers(uuid, text, text, text) to service_role;
revoke execute on function take_held_answers(uuid, timestamptz) from public, anon, authenticated;
grant execute on function take_held_answers(uuid, timestamptz) to service_role;

-- A stranger's From fields were never counted, so their rows can't be
-- confirmed once that address joins the project. (canConfirm also refuses
-- the stranger's detail, which covers rows written before the deploy.)
update client_messages set single_sender = null
where direction = 'in' and kind = 'reply' and status = 'unverified'
  and status_detail = 'From an address that isn''t on this project, so it''s only shown to you.'
  and single_sender is not null;

-- A delivery event on a send with several recipients: delivered always wins
-- and keeps the detail; a failure sets the status only from sent or delayed.
-- A note is added once: not when a note already there starts with p_key
-- ('Didn''t reach <address>:', so one note per address), or, with no key, is
-- the same whole note. The caller names the key because a provider's bounce
-- message can hold ': ' itself. The match is anchored at a note's start, so
-- one address never matches inside another. One statement per event, so two
-- events at once don't lose a note.
drop function if exists note_delivery(text, text, text);
create or replace function note_delivery(
  p_resend_id text, p_status text, p_note text default null, p_key text default null
)
returns table (project_id uuid, status text)
language sql as $$
  with k as (select coalesce(nullif(p_key, ''), p_note) as prefix)
  update client_messages m set
    status = case
      when p_status = 'delivered' then 'delivered'
      when m.status in ('sent', 'delayed') then p_status
      else m.status end,
    status_detail = case
      when p_note is null or p_note = '' then m.status_detail
      when m.status_detail is null then p_note
      when starts_with(m.status_detail, k.prefix)
        or position(' ' || k.prefix in m.status_detail) > 0 then m.status_detail
      else m.status_detail || ' ' || p_note end
  from k
  where m.resend_id = p_resend_id or m.copy_resend_ids @> array[p_resend_id]
  returning m.project_id, m.status;
$$;
revoke execute on function note_delivery(text, text, text, text) from public, anon, authenticated;
grant execute on function note_delivery(text, text, text, text) to service_role;

-- One more copy of a Gmail email (Gmail hands Resend one per recipient) on its
-- row, in one statement: its Resend id, its Message-ID and its recipient, each
-- added once (the recipient compared as the view splits to_addr). A dropped
-- row (automatic mail) takes no copies. Answers the row's project, or nothing
-- when no live gmail row holds the key or the copy is already there.
create or replace function add_gmail_copy(p_key text, p_resend_id text, p_message_id text, p_address text)
returns table (project_id uuid)
language sql as $$
  update client_messages m set
    copy_resend_ids = array_append(m.copy_resend_ids, p_resend_id),
    copy_message_ids = case
      when p_message_id is null or p_message_id = '' or m.copy_message_ids @> array[p_message_id]
        then m.copy_message_ids
      else array_append(m.copy_message_ids, p_message_id) end,
    to_addr = case
      when p_address is null or p_address = ''
        or regexp_split_to_array(lower(coalesce(m.to_addr, '')), '[\s<>,;"]+') @> array[lower(p_address)]
        then m.to_addr
      when m.to_addr is null or m.to_addr = '' then p_address
      else m.to_addr || ', ' || p_address end
  where m.idempotency_key = p_key
    and m.kind = 'gmail'
    and m.status <> 'dropped'
    and not (m.copy_resend_ids @> array[p_resend_id])
  returning m.project_id;
$$;
revoke execute on function add_gmail_copy(text, text, text, text) from public, anon, authenticated;
grant execute on function add_gmail_copy(text, text, text, text) to service_role;

-- When each side last wrote, per project. last_in_at: the couple's newest
-- received message (received, so not an out-of-office notice or held mail),
-- read by its sender's address: a portal post, a repeat inquiry or mail from
-- the client's or the partner's address counts; a vendor's, a second
-- photographer's, a removed partner's or a Cc'd person's never does, and
-- neither does an emailed inquiry's own email (its founding row), which is
-- the inquiry. last_out_at: the owner's newest message out that actually went
-- (composed here, answered from Gmail, a reply posted in the portal, or mail
-- filed or sent from Gmail that named the client or the partner in To or Cc
-- (a gmail row's recipients are all in to_addr); filed mail
-- with no recipient recorded doesn't count). Automatic emails don't count as
-- the owner writing. last_held_at: the newest mail from the client's or the
-- partner's address that couldn't be verified, so Today can point at it.
-- Matches isConversation and heldFromClient in src/lib/message-visibility.ts.
-- security_invoker keeps the view under the tables' row-level security, so it
-- opens nothing the tables don't.
create or replace view client_last_contact with (security_invoker = true) as
select
  m.project_id,
  max(m.sent_at) filter (
    where m.direction = 'in'
      and m.status = 'received'
      and lower(trim(coalesce(substring(m.from_addr from '<([^<>]+)>\s*$'), m.from_addr)))
          in (nullif(lower(trim(r.email)), ''), nullif(lower(trim(r.partner_email)), ''))
      -- An emailed inquiry's own email, filed under the project's mail key
      -- for the email it was made from, is the inquiry, not the client
      -- writing. Matches isFoundingRow in src/lib/message-visibility.ts.
      and not (
        coalesce(r.source_mail_id, '') <> ''
        and coalesce(m.idempotency_key, '') = 'mail-' || r.id || '-' || r.source_mail_id
      )
  ) as last_in_at,
  max(m.sent_at) filter (
    where m.direction = 'out'
      and m.kind in ('compose', 'relay', 'imported', 'gmail', 'portal')
      and m.status in ('sent', 'delivered', 'delayed')
      and (
        -- FILED_OUT_KINDS in src/lib/message-visibility.ts: Julian's mail filed
        -- from outside the site counts only when the client or partner was in
        -- To or Cc. A new filed kind joins both lists.
        m.kind not in ('imported', 'gmail')
        or regexp_split_to_array(lower(concat_ws(',', m.to_addr, m.cc_addr)), '[\s<>,;"]+')
           && array[nullif(lower(trim(r.email)), ''), nullif(lower(trim(r.partner_email)), '')]
      )
  ) as last_out_at,
  max(m.sent_at) filter (
    where m.direction = 'in'
      and m.status = 'unverified'
      and m.kind in ('reply', 'direct')
      and lower(trim(coalesce(substring(m.from_addr from '<([^<>]+)>\s*$'), m.from_addr)))
          in (nullif(lower(trim(r.email)), ''), nullif(lower(trim(r.partner_email)), ''))
  ) as last_held_at
from client_messages m
join client_records r on r.id = m.project_id
group by m.project_id;
revoke all on client_last_contact from public, anon, authenticated;

notify pgrst, 'reload schema';

-- Retired columns: the gallery link (now a 'gallery' entry in the documents
-- array), the portal notes and the owner's reply (now on the thread), the
-- private notes box (now the activity log's first entry) and the client's last
-- edit time. The code stops reading a column first, and only then is it
-- dropped. Production runs these only as phase 2, after the deploy is live and
-- checked. Never run the whole file while a deploy that reads them is live.
alter table client_records drop column if exists gallery_url;
alter table client_records drop column if exists client_notes;
alter table client_records drop column if exists client_notes_reply;
alter table client_records drop column if exists internal_notes;
alter table client_records drop column if exists last_client_update;

notify pgrst, 'reload schema';
