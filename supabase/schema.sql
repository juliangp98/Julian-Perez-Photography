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
  -- The booking's id (bookings.id) on a booking's session; one no bookings
  -- row names is a one-off, grouped by older code. Written by the booking
  -- functions below.
  bundle_id uuid,
  -- A copy of the booking's label, written with bundle_id.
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
-- bundle_id is the booking's id and bundle_label a copy of its label (Bookings,
-- below).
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

-- Add-ons on a session, billed on an ordinary invoice: a list of {id, name,
-- price}, the price as agreed, in words. The client sees them; a second
-- photographer's read never selects them.
alter table client_records add column if not exists add_ons jsonb not null default '[]'::jsonb check (jsonb_typeof(add_ons) = 'array');

create or replace function add_add_on(p_id uuid, p_item jsonb)
returns text language plpgsql as $$
begin
  update client_records r set add_ons = r.add_ons || jsonb_build_array(p_item), updated_at = now()
    where r.id = p_id and jsonb_array_length(r.add_ons) < 20;
  if found then return 'added'; end if;
  return case when exists (select 1 from client_records r where r.id = p_id) then 'full' else 'missing' end;
end
$$;

create or replace function remove_add_on(p_id uuid, p_item_id text)
returns boolean language plpgsql as $$
begin
  update client_records r set updated_at = now(), add_ons = coalesce((select jsonb_agg(d order by ord)
      from jsonb_array_elements(r.add_ons) with ordinality as t(d, ord)
      where d->>'id' is distinct from p_item_id), '[]'::jsonb)
    where r.id = p_id;
  return found;
end
$$;

revoke execute on function add_add_on(uuid, jsonb), remove_add_on(uuid, text) from public, anon, authenticated;
grant execute on function add_add_on(uuid, jsonb), remove_add_on(uuid, text) to service_role;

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

-- Bookings: one booking, several sessions. A booking holds only what spans
-- its sessions: its name (shown to the client), the owner's notes, when it
-- was made, and its own contract, payments and terms. Each session is a
-- client_records row whose bundle_id is the booking's id; it keeps its own
-- date, status, questionnaire, mail and thread address. The client and the
-- partner are read from the sessions, which share one pair of addresses
-- (booking_pair), stored normalised: the client's lower-cased and trimmed,
-- the partner's the same, or null when blank or the client's own.
-- bundle_label stays a copy of the label, for code from before bookings.
-- Written only through the functions below (src/lib/bookings-store.ts); each
-- takes the booking's row lock before it reads or writes the pair or the
-- money. No foreign key yet: rows grouped by older code get their booking
-- from backfill_bookings().
create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  label text not null check (char_length(btrim(label)) between 1 and 100),
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table bookings enable row level security;

-- What an AI tool worked out for a booking, by kind (today the thread
-- summary across its sessions). Owner-only, like the rest of the row.
alter table bookings add column if not exists ai_results jsonb not null default '{}'::jsonb;

-- A booking's own contract, payments and terms. Links only, never a stored
-- file (the route refuses one). Amounts are whole cents. `payments` is a list
-- of {id, kind, label, amountCents?, dueAt?, url?, paidAt?, addedAt}, at most
-- one of kind "retainer". `credit_note` is the owner's alone.
alter table bookings add column if not exists contract_url text check (char_length(contract_url) <= 2000);
alter table bookings add column if not exists contract_added_at timestamptz;
alter table bookings add column if not exists payments jsonb not null default '[]'::jsonb check (jsonb_typeof(payments) = 'array');
alter table bookings add column if not exists plan text check (plan in ('per-session', 'total'));
alter table bookings add column if not exists package_name text check (char_length(btrim(package_name)) between 1 and 200);
alter table bookings add column if not exists total_cents integer check (total_cents between 1 and 100000000);
alter table bookings add column if not exists credit_cents integer check (credit_cents between 1 and 100000000);
alter table bookings add column if not exists credit_note text check (char_length(credit_note) <= 500);

-- Whether a booking holds a contract, a payment or any of its terms
-- (holdsMoney in src/lib/booking-money.ts lists the same columns).
create or replace function booking_holds_money(b bookings)
returns boolean language sql immutable as $$
  select b.contract_url is not null or b.payments <> '[]'::jsonb or b.plan is not null
    or b.package_name is not null or b.total_cents is not null or b.credit_cents is not null
$$;

-- A session a booking's package includes ("Included in <package>"), naming
-- that package. Never written into package, which stays the session's own.
-- Kept as written while the session is in the booking, and cleared when it
-- leaves.
alter table client_records add column if not exists included_in text;

-- Whether the project's people are OK with a journal post about it, as the
-- owner noted it (OnlineSharing in src/lib/sharing.ts): the answer, whose first
-- name may be used, the kids, a note, when it was saved, which of their
-- written limits it was checked against, and the first names it was noted for.
-- Read only by the owner's one-project read and the projects that bear on it,
-- never by the portal or a second photographer.
alter table client_records add column if not exists online_sharing jsonb
  check (jsonb_typeof(online_sharing) = 'object');

-- The pair a booking's sessions share: the client's and the partner's
-- addresses, lower-cased and trimmed, blanks left out, sorted, each once.
create or replace function booking_pair(p_email text, p_partner text)
returns text[] language sql immutable as $$
  select coalesce(array_agg(distinct a order by a), '{}'::text[])
  from unnest(array[
    nullif(lower(btrim(coalesce(p_email, ''))), ''),
    nullif(lower(btrim(coalesce(p_partner, ''))), '')
  ]) as a
  where a is not null
$$;

-- Puts projects in a booking, making it when p_booking is null (named
-- p_label), and stores each joined row's addresses normalised. A row taken
-- from an older group (a bundle_id with no booking) leaves it, and a row of
-- that group left alone by it is cleared, so no lone group is left behind.
-- Refused, writing nothing: 'missing' (an id or the booking isn't there, or
-- a new booking has no name), 'other-booking' (a project is in another
-- booking), 'no-email' (one has no client email), 'mixed' (the projects and
-- the booking's sessions don't share one pair).
create or replace function join_booking(p_booking uuid, p_label text, p_ids uuid[])
returns table (outcome text, booking_id uuid)
language plpgsql as $$
declare
  v_label text;
  v_ids uuid[] := array(select distinct unnest(p_ids));
  v_old uuid[];
begin
  if p_booking is not null then
    select b.label into v_label from bookings b where b.id = p_booking for update;
    if not found then return query select 'missing'::text, p_booking; return; end if;
  else
    v_label := left(btrim(coalesce(p_label, '')), 100);
    if v_label = '' then return query select 'missing'::text, null::uuid; return; end if;
  end if;
  perform 1 from client_records r
    where r.id = any(v_ids) or (p_booking is not null and r.bundle_id = p_booking)
    for update;
  if (select count(*) from client_records r where r.id = any(v_ids)) <> cardinality(v_ids) then
    return query select 'missing'::text, p_booking; return;
  end if;
  if exists (
    select 1 from client_records r join bookings b on b.id = r.bundle_id
    where r.id = any(v_ids) and r.bundle_id is distinct from p_booking
  ) then
    return query select 'other-booking'::text, p_booking; return;
  end if;
  if exists (select 1 from client_records r
      where (r.id = any(v_ids) or (p_booking is not null and r.bundle_id = p_booking))
        and btrim(coalesce(r.email, '')) = '') then
    return query select 'no-email'::text, p_booking; return;
  end if;
  if (select count(distinct booking_pair(r.email, r.partner_email)) from client_records r
      where r.id = any(v_ids) or (p_booking is not null and r.bundle_id = p_booking)) <> 1 then
    return query select 'mixed'::text, p_booking; return;
  end if;
  -- The older groups the joined rows come from.
  v_old := array(select distinct r.bundle_id from client_records r
    where r.id = any(v_ids) and r.bundle_id is not null and r.bundle_id is distinct from p_booking);
  perform 1 from client_records r where r.bundle_id = any(v_old) for update;
  if p_booking is null then
    insert into bookings (label) values (v_label) returning id into p_booking;
  end if;
  update client_records r set
    bundle_id = p_booking,
    bundle_label = v_label,
    email = lower(btrim(r.email)),
    partner_email = nullif(nullif(lower(btrim(r.partner_email)), ''), lower(btrim(r.email))),
    updated_at = now()
    where r.id = any(v_ids);
  update client_records r set bundle_id = null, bundle_label = null, updated_at = now()
    where r.bundle_id = any(v_old)
      and (select count(*) from client_records s where s.bundle_id = r.bundle_id) = 1;
  return query select 'joined'::text, p_booking;
end
$$;

-- Ends a booking left bare: no sessions, or one session, no notes and no
-- money (booking_holds_money). Every session counts, closed ones included. A
-- session it releases loses bundle_id, bundle_label and included_in, and the
-- thread summary it saved before it joined, so its next summary reads its own
-- thread afresh. Answers whether it ended.
create or replace function dissolve_booking(p_booking uuid)
returns boolean language plpgsql as $$
declare v_booking bookings; v_left int;
begin
  select * into v_booking from bookings b where b.id = p_booking for update;
  if not found then return false; end if;
  select count(*) into v_left from client_records r where r.bundle_id = p_booking;
  if v_left = 0 or (v_left = 1 and btrim(v_booking.notes) = '' and not booking_holds_money(v_booking)) then
    update client_records r set bundle_id = null, bundle_label = null, included_in = null,
      ai_results = coalesce(r.ai_results, '{}'::jsonb) - 'thread-summary', updated_at = now()
      where r.bundle_id = p_booking;
    delete from bookings b where b.id = p_booking;
    return true;
  end if;
  return false;
end
$$;

-- Takes one session out of its booking (it loses bundle_id, bundle_label,
-- included_in and the thread summary it saved before it joined), then ends
-- the booking if that left it bare. 'missing' when the session isn't in that
-- booking. Writing nothing: 'money' when the booking holds money and this is
-- its last session, or p_keep_one is set (the portal), and 'last' when
-- p_keep_one is set and it is the booking's only session.
create or replace function leave_booking(p_id uuid, p_booking uuid, p_keep_one boolean default false)
returns table (outcome text, dissolved boolean)
language plpgsql as $$
declare v_booking bookings; v_last boolean;
begin
  select * into v_booking from bookings b where b.id = p_booking for update;
  if not exists (select 1 from client_records r where r.id = p_id and r.bundle_id = p_booking) then
    return query select 'missing'::text, false; return;
  end if;
  v_last := not exists (select 1 from client_records r where r.bundle_id = p_booking and r.id <> p_id);
  if (p_keep_one or v_last) and coalesce(booking_holds_money(v_booking), false) then return query select 'money'::text, false; return; end if;
  if p_keep_one and v_last then return query select 'last'::text, false; return; end if;
  update client_records r set bundle_id = null, bundle_label = null, included_in = null,
    ai_results = coalesce(r.ai_results, '{}'::jsonb) - 'thread-summary', updated_at = now()
    where r.id = p_id and r.bundle_id = p_booking;
  return query select 'left'::text, dissolve_booking(p_booking);
end
$$;

-- Joins p_from into p_into: its sessions move with their addresses stored
-- normalised, its notes follow p_into's after a blank line, the earlier made
-- date is kept, the payments join (p_into's first), each of the contract and
-- the terms is kept from whichever booking has it, and p_from ends. Both rows
-- are locked in id order, so two merges can't wait on each other. Refused,
-- writing nothing: 'mixed' when the two don't share one pair, 'both-contract'
-- and 'both-retainer' when each has one, 'both-terms' when both have the same
-- one of package, total or credit, or two different plans, 'notes-too-long'
-- when the joined notes would pass 5,000 characters (the limit a save of the
-- notes has), 'missing' when either is gone.
create or replace function merge_bookings(p_into uuid, p_from uuid)
returns text language plpgsql as $$
declare v_into bookings; v_from bookings; v_notes text;
begin
  if p_into = p_from then return 'missing'; end if;
  perform 1 from bookings b where b.id in (p_into, p_from) order by b.id for update;
  select * into v_into from bookings b where b.id = p_into;
  if not found then return 'missing'; end if;
  select * into v_from from bookings b where b.id = p_from;
  if not found then return 'missing'; end if;
  perform 1 from client_records r where r.bundle_id in (p_into, p_from) for update;
  if (select count(distinct booking_pair(r.email, r.partner_email)) from client_records r
      where r.bundle_id in (p_into, p_from)) <> 1 then return 'mixed'; end if;
  if v_into.contract_url is not null and v_from.contract_url is not null then return 'both-contract'; end if;
  -- A contract on a session counts as its booking's when that booking has its
  -- own retainer and no contract link (bookingPaper in src/lib/bookings.ts).
  if (v_into.contract_url is null) <> (v_from.contract_url is null)
    and (case when v_into.contract_url is null then v_into.payments else v_from.payments end) @> '[{"kind":"retainer"}]'::jsonb
    and exists (select 1 from client_records r, jsonb_array_elements(r.documents) d
      where r.bundle_id = case when v_into.contract_url is null then p_into else p_from end
        and coalesce(r.status, '') not in ('archived', 'lost', 'declined')
        and d->>'type' = 'contract' and coalesce(d->>'uploadedBy', '') <> 'client') then return 'both-contract'; end if;
  if v_into.payments @> '[{"kind":"retainer"}]'::jsonb and v_from.payments @> '[{"kind":"retainer"}]'::jsonb then return 'both-retainer'; end if;
  if (v_into.package_name is not null and v_from.package_name is not null)
    or (v_into.total_cents is not null and v_from.total_cents is not null)
    or (v_into.credit_cents is not null and v_from.credit_cents is not null)
    or v_into.plan <> v_from.plan then return 'both-terms'; end if;
  v_notes := concat_ws(E'\n\n', nullif(btrim(v_into.notes), ''), nullif(btrim(v_from.notes), ''));
  if char_length(v_notes) > 5000 then return 'notes-too-long'; end if;
  update client_records r set bundle_id = p_into, bundle_label = v_into.label, email = lower(btrim(r.email)),
    partner_email = nullif(nullif(lower(btrim(r.partner_email)), ''), lower(btrim(r.email))), updated_at = now()
    where r.bundle_id = p_from;
  update bookings b set notes = v_notes, created_at = least(v_into.created_at, v_from.created_at),
    contract_url = coalesce(v_into.contract_url, v_from.contract_url),
    contract_added_at = coalesce(v_into.contract_added_at, v_from.contract_added_at),
    payments = v_into.payments || v_from.payments, plan = coalesce(v_into.plan, v_from.plan),
    package_name = coalesce(v_into.package_name, v_from.package_name),
    total_cents = coalesce(v_into.total_cents, v_from.total_cents),
    credit_cents = coalesce(v_into.credit_cents, v_from.credit_cents),
    credit_note = coalesce(v_into.credit_note, v_from.credit_note), updated_at = now()
    where b.id = p_into;
  delete from bookings b where b.id = p_from;
  return 'merged';
end
$$;

-- Renames a booking and its sessions' copy of the name together.
create or replace function rename_booking(p_id uuid, p_label text)
returns boolean language plpgsql as $$
begin
  update bookings b set label = left(btrim(p_label), 100), updated_at = now() where b.id = p_id;
  if not found then return false; end if;
  update client_records r set bundle_label = left(btrim(p_label), 100) where r.bundle_id = p_id;
  return true;
end
$$;

-- Adds a session to a booking, copying the client, the partner, the phone,
-- the partner's name and how they pay from p_from (one of its sessions) in
-- the same statement, under the booking's lock, so the new session always
-- carries the booking's pair. Null when p_from isn't in that booking.
create or replace function add_booking_session(p_booking uuid, p_from uuid, p_session jsonb)
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  perform 1 from bookings b where b.id = p_booking for update;
  insert into client_records (
    client_name, email, phone, partner_name, partner_email, payment_method,
    service_type, package, included_in, event_date, status, source,
    bundle_id, bundle_label, status_history)
  select r.client_name, r.email, r.phone, r.partner_name, r.partner_email, r.payment_method,
    p_session->>'service_type', nullif(p_session->>'package', ''),
    nullif(p_session->>'included_in', ''), nullif(p_session->>'event_date', ''),
    p_session->>'status', 'booking', b.id, b.label, p_session->'status_history'
  from client_records r join bookings b on b.id = r.bundle_id
  where r.id = p_from and b.id = p_booking
  returning id into v_id;
  return v_id;
end
$$;

-- Changes one address of a booking's pair on every session, or on none,
-- under the booking's lock. p_from becomes p_to wherever it is the client's
-- or the partner's address, compared folded. p_from null: p_to becomes every
-- session's partner (each had none). p_to null: the partner p_from comes off
-- every session. Refused, writing nothing: 'cc' (p_to is on a session's Cc
-- list), 'taken' (p_to is already in the pair), 'changed' (a session's pair
-- no longer holds p_from, or already has a partner), 'client-elsewhere' (the
-- partner to take off is a session's client), 'missing' (no booking or no
-- sessions). Addresses come normalised.
create or replace function replace_booking_address(p_booking uuid, p_from text, p_to text)
returns text language plpgsql as $$
begin
  perform 1 from bookings b where b.id = p_booking for update;
  if not found then return 'missing'; end if;
  perform 1 from client_records r where r.bundle_id = p_booking for update;
  if not found then return 'missing'; end if;
  if p_to is not null and exists (select 1 from client_records r
      where r.bundle_id = p_booking and r.cc_emails @> array[p_to]) then return 'cc'; end if;
  if p_to is not null and exists (select 1 from client_records r
      where r.bundle_id = p_booking and booking_pair(r.email, r.partner_email) @> array[p_to]) then
    return 'taken';
  end if;
  if p_from is null then
    if exists (select 1 from client_records r
        where r.bundle_id = p_booking and nullif(btrim(r.partner_email), '') is not null) then
      return 'changed';
    end if;
    update client_records r set partner_email = p_to, updated_at = now() where r.bundle_id = p_booking;
    return 'done';
  end if;
  if exists (select 1 from client_records r
      where r.bundle_id = p_booking and not (booking_pair(r.email, r.partner_email) @> array[p_from])) then
    return 'changed';
  end if;
  if p_to is null then
    if exists (select 1 from client_records r
        where r.bundle_id = p_booking and lower(btrim(r.email)) = p_from) then return 'client-elsewhere'; end if;
    update client_records r set partner_email = null, updated_at = now() where r.bundle_id = p_booking;
    return 'done';
  end if;
  update client_records r set
    email = case when lower(btrim(r.email)) = p_from then p_to else r.email end,
    partner_email = case when lower(btrim(r.partner_email)) = p_from then p_to else r.partner_email end,
    updated_at = now()
  where r.bundle_id = p_booking;
  return 'done';
end
$$;

-- Makes a booking for each group older code made (two or more rows sharing
-- a bundle_id, one pair, a client email on each) that has none, dated from
-- its earliest project, and stores its rows' addresses normalised; clears
-- bundle_id on a row no other row shares and no booking names. Groups with
-- mixed people are left for the owner's worklist. Given ids, it acts on
-- those groups alone (the tests, on a shared store); bare, on every group.
-- Safe to re-run: it never touches a booking that exists, a label, or
-- updated_at. Answers what it did, within its scope.
create or replace function backfill_bookings(p_bundle_ids uuid[] default null)
returns table (made int, cleared int, left_mixed int)
language plpgsql as $$
declare v_new uuid[]; v_cleared int; v_mixed int;
begin
  with added as (
    insert into bookings (id, label, created_at)
    select r.bundle_id,
      left(coalesce(nullif(btrim(min(r.bundle_label)), ''), 'Booking'), 100),
      min(r.created_at)
    from client_records r
    where r.bundle_id is not null
      and (p_bundle_ids is null or r.bundle_id = any(p_bundle_ids))
      and not exists (select 1 from bookings b where b.id = r.bundle_id)
    group by r.bundle_id
    having count(*) >= 2
      and count(distinct booking_pair(r.email, r.partner_email)) = 1
      and bool_and(btrim(coalesce(r.email, '')) <> '')
    on conflict (id) do nothing
    returning id
  )
  select coalesce(array_agg(id), '{}'::uuid[]) into v_new from added;
  update client_records r set
    email = lower(btrim(r.email)),
    partner_email = nullif(nullif(lower(btrim(r.partner_email)), ''), lower(btrim(r.email)))
  where r.bundle_id = any(v_new);
  update client_records r set bundle_id = null, bundle_label = null
  where r.bundle_id is not null
    and (p_bundle_ids is null or r.bundle_id = any(p_bundle_ids))
    and not exists (select 1 from bookings b where b.id = r.bundle_id)
    and not exists (select 1 from client_records s where s.bundle_id = r.bundle_id and s.id <> r.id);
  get diagnostics v_cleared = row_count;
  select count(distinct r.bundle_id) into v_mixed from client_records r
    where r.bundle_id is not null
      and (p_bundle_ids is null or r.bundle_id = any(p_bundle_ids))
      and not exists (select 1 from bookings b where b.id = r.bundle_id);
  return query select cardinality(v_new), v_cleared, v_mixed;
end
$$;

-- Saves one kind of a booking's AI results without touching the others
-- (save_ai_result's twin). False when the booking is gone, with nothing
-- saved.
create or replace function save_booking_ai_result(p_id uuid, p_kind text, p_result jsonb)
returns boolean language plpgsql as $$
begin
  update bookings
  set ai_results = jsonb_set(coalesce(ai_results, '{}'::jsonb), array[p_kind], p_result)
  where id = p_id;
  return found;
end
$$;

-- The portal's join into a booking that exists: join_booking, refused with
-- 'money' under the same lock when the booking holds money.
create or replace function join_booking_as_client(p_booking uuid, p_ids uuid[])
returns table (outcome text, booking_id uuid)
language plpgsql as $$
declare v_booking bookings;
begin
  select * into v_booking from bookings b where b.id = p_booking for update;
  if not found then return query select 'missing'::text, p_booking; return; end if;
  if booking_holds_money(v_booking) then return query select 'money'::text, p_booking; return; end if;
  return query select j.outcome, j.booking_id from join_booking(p_booking, null, p_ids) j;
end
$$;

-- Sets, or with null clears, the contract's link. A new address counts as
-- added now; the same one keeps its day. False when there's no such booking.
create or replace function set_booking_contract(p_booking uuid, p_url text)
returns boolean language plpgsql as $$
begin
  update bookings b set contract_url = p_url, updated_at = now(),
    contract_added_at = case when p_url is null then null when b.contract_url = p_url then b.contract_added_at else now() end
  where b.id = p_booking;
  return found;
end
$$;

-- Adds a payment: 'added', 'missing', 'retainer' (there's one already) or
-- 'full' (24).
create or replace function add_booking_payment(p_booking uuid, p_payment jsonb)
returns text language plpgsql as $$
declare v_payments jsonb;
begin
  select b.payments into v_payments from bookings b where b.id = p_booking for update;
  if not found then return 'missing'; end if;
  if p_payment->>'kind' = 'retainer' and v_payments @> '[{"kind":"retainer"}]'::jsonb then return 'retainer'; end if;
  if jsonb_array_length(v_payments) >= 24 then return 'full'; end if;
  update bookings b set payments = v_payments || jsonb_build_array(p_payment), updated_at = now() where b.id = p_booking;
  return 'added';
end
$$;

-- Merges p_patch into one payment; a null clears that key. 'saved', 'missing'
-- (the booking or the payment is gone) or, writing nothing, 'retainer' (the
-- patch would make a second one).
create or replace function patch_booking_payment(p_booking uuid, p_payment_id text, p_patch jsonb)
returns text language plpgsql as $$
declare v_payments jsonb;
begin
  select b.payments into v_payments from bookings b where b.id = p_booking for update;
  if not found or not (v_payments @> jsonb_build_array(jsonb_build_object('id', p_payment_id))) then return 'missing'; end if;
  if p_patch->>'kind' = 'retainer' and exists (select 1 from jsonb_array_elements(v_payments) d
      where d->>'kind' = 'retainer' and d->>'id' is distinct from p_payment_id) then return 'retainer'; end if;
  update bookings b set updated_at = now(),
    payments = (select jsonb_agg(case when d->>'id' = p_payment_id then jsonb_strip_nulls(d || p_patch) else d end order by ord)
      from jsonb_array_elements(v_payments) with ordinality as t(d, ord))
  where b.id = p_booking;
  return 'saved';
end
$$;

-- Takes a payment off. False when the booking or the payment is gone.
create or replace function remove_booking_payment(p_booking uuid, p_payment_id text)
returns boolean language plpgsql as $$
begin
  update bookings b set updated_at = now(), payments = coalesce((select jsonb_agg(d order by ord)
      from jsonb_array_elements(b.payments) with ordinality as t(d, ord)
      where d->>'id' is distinct from p_payment_id), '[]'::jsonb)
  where b.id = p_booking and b.payments @> jsonb_build_array(jsonb_build_object('id', p_payment_id));
  return found;
end
$$;

-- Changes the terms p_patch names (plan, package, total, credit, note; a null
-- clears one). 'saved', 'missing' or, writing nothing, 'credit' when a new
-- total or credit leaves the credit over the total. A note without a credit
-- isn't kept.
create or replace function set_booking_terms(p_booking uuid, p_patch jsonb)
returns text language plpgsql as $$
declare v bookings;
begin
  select * into v from bookings b where b.id = p_booking for update;
  if not found then return 'missing'; end if;
  if p_patch ? 'plan' then v.plan := p_patch->>'plan'; end if;
  if p_patch ? 'package' then v.package_name := p_patch->>'package'; end if;
  if p_patch ? 'total' then v.total_cents := (p_patch->>'total')::integer; end if;
  if p_patch ? 'credit' then v.credit_cents := (p_patch->>'credit')::integer; end if;
  if p_patch ? 'note' then v.credit_note := p_patch->>'note'; end if;
  if v.credit_cents is null then v.credit_note := null; end if;
  if (p_patch ? 'total' or p_patch ? 'credit') and v.credit_cents > v.total_cents then return 'credit'; end if;
  update bookings b set plan = v.plan, package_name = v.package_name, total_cents = v.total_cents,
    credit_cents = v.credit_cents, credit_note = v.credit_note, updated_at = now()
  where b.id = p_booking;
  return 'saved';
end
$$;

-- Sets how they'll pay on every session of a booking together.
create or replace function set_booking_payment_method(p_booking uuid, p_method text)
returns boolean language plpgsql as $$
begin
  perform 1 from bookings b where b.id = p_booking for update;
  if not found then return false; end if;
  update client_records r set payment_method = p_method, updated_at = now() where r.bundle_id = p_booking;
  return true;
end
$$;

-- Moves the owner's contract or invoice from a session to its booking, with
-- the day it was added and an invoice's due and paid days, matched by its id
-- and address; a label is cut to 80 characters. p_as: 'contract', 'retainer'
-- or 'payment'. 'moved', or writing nothing 'missing', 'contract' or
-- 'retainer' (the booking has one), 'full'.
create or replace function move_to_booking(p_booking uuid, p_id uuid, p_doc_id text, p_url text, p_as text)
returns text language plpgsql as $$
declare v_booking bookings; v_docs jsonb; v_doc jsonb;
begin
  if p_as not in ('contract', 'retainer', 'payment') then return 'missing'; end if;
  select * into v_booking from bookings b where b.id = p_booking for update;
  if not found then return 'missing'; end if;
  select r.documents into v_docs from client_records r where r.id = p_id and r.bundle_id = p_booking for update;
  if not found then return 'missing'; end if;
  select d into v_doc from jsonb_array_elements(v_docs) d
    where d->>'id' = p_doc_id and d->>'url' = p_url and coalesce(d->>'uploadedBy', '') <> 'client'
      and d->>'type' = case when p_as = 'contract' then 'contract' else 'invoice' end limit 1;
  if v_doc is null then return 'missing'; end if;
  if p_as = 'contract' then
    if v_booking.contract_url is not null then return 'contract'; end if;
    update bookings b set contract_url = p_url, updated_at = now(),
      contract_added_at = coalesce((v_doc->>'uploadedAt')::timestamptz, now()) where b.id = p_booking;
  else
    if p_as = 'retainer' and v_booking.payments @> '[{"kind":"retainer"}]'::jsonb then return 'retainer'; end if;
    if jsonb_array_length(v_booking.payments) >= 24 then return 'full'; end if;
    update bookings b set updated_at = now(), payments = v_booking.payments || jsonb_build_array(jsonb_strip_nulls(
      jsonb_build_object('id', p_doc_id, 'kind', p_as, 'url', p_url,
        'label', coalesce(nullif(left(btrim(v_doc->>'label'), 80), ''), initcap(p_as)),
        'dueAt', v_doc->>'dueAt', 'paidAt', v_doc->>'paidAt',
        'addedAt', coalesce(v_doc->>'uploadedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))))
      where b.id = p_booking;
  end if;
  update client_records r set updated_at = now(), documents = coalesce((select jsonb_agg(d order by ord)
      from jsonb_array_elements(v_docs) with ordinality as t(d, ord)
      where d->>'id' is distinct from p_doc_id), '[]'::jsonb)
    where r.id = p_id;
  return 'moved';
end
$$;

-- What the booking welcome does to the booking's other sessions (p_ids, those
-- sharing its paper at Booked or later, from welcomeMoves in
-- src/lib/bookings.ts): one still at Booked moves to Contract signed with
-- p_entry in its log, and a follow-up whose note is among p_settles is cleared
-- on any of them. Answers the ids moved, or null when the booking is gone.
create or replace function confirm_booking_sessions(p_booking uuid, p_ids uuid[], p_entry jsonb, p_settles text[])
returns uuid[] language plpgsql as $$
declare v_moved uuid[];
begin
  perform 1 from bookings b where b.id = p_booking for update;
  if not found then return null; end if;
  with moved as (
    update client_records r set status = 'contract-signed',
      status_history = coalesce(r.status_history, '[]'::jsonb) || jsonb_build_array(p_entry), updated_at = now()
    where r.bundle_id = p_booking and r.id = any(p_ids) and r.status = 'booked'
    returning r.id as moved_id
  )
  select coalesce(array_agg(m.moved_id), '{}'::uuid[]) into v_moved from moved m;
  update client_records r set follow_up_at = null, follow_up_note = null, updated_at = now()
    where r.bundle_id = p_booking and r.id = any(p_ids) and r.follow_up_note = any(p_settles);
  return v_moved;
end
$$;

-- Starts a bundle's booking from a project in none, all of it or nothing: the
-- booking (join_booking), the project as the session that holds the bundle's
-- name, the bundle's other sessions (add_booking_session), the terms
-- (set_booking_terms) and the payments (add_booking_payment). join_booking's
-- answer is handed back when it isn't 'joined', with nothing written; after
-- it, a step that refuses raises, so all of it rolls back. p_project holds
-- package, event_date (given only when the project has no day yet; without it
-- the date stays as it is) and project_name (kept only when it has none).
-- p_sessions holds add_booking_session's keys and project_name, in the
-- bundle's order: rows made in one transaction share one created time, so
-- each is set a millisecond after the last to keep that order.
create or replace function start_bundle_booking(p_id uuid, p_label text, p_project jsonb, p_sessions jsonb, p_terms jsonb, p_payments jsonb)
returns table (outcome text, booking_id uuid)
language plpgsql as $$
declare v_outcome text; v_booking uuid; v_session uuid; v_item jsonb; v_place bigint;
begin
  select j.outcome, j.booking_id into v_outcome, v_booking from join_booking(null, p_label, array[p_id]) j;
  if v_outcome is distinct from 'joined' then return query select v_outcome, v_booking; return; end if;
  update client_records r set
    package = p_project->>'package',
    included_in = null,
    event_date = coalesce(nullif(p_project->>'event_date', ''), r.event_date),
    project_name = case when btrim(coalesce(r.project_name, '')) = '' then nullif(p_project->>'project_name', '') else r.project_name end,
    updated_at = now()
    where r.id = p_id;
  for v_item, v_place in
    select t.d, t.ord from jsonb_array_elements(p_sessions) with ordinality as t(d, ord) order by t.ord
  loop
    v_session := add_booking_session(v_booking, p_id, v_item);
    if v_session is null then raise exception 'start_bundle_booking: session % was not added', v_place; end if;
    update client_records r set created_at = now() + v_place * interval '1 millisecond',
      project_name = nullif(v_item->>'project_name', '')
      where r.id = v_session;
  end loop;
  v_outcome := set_booking_terms(v_booking, p_terms);
  if v_outcome is distinct from 'saved' then raise exception 'start_bundle_booking: the terms were refused (%)', v_outcome; end if;
  for v_item, v_place in
    select t.d, t.ord from jsonb_array_elements(p_payments) with ordinality as t(d, ord) order by t.ord
  loop
    v_outcome := add_booking_payment(v_booking, v_item);
    if v_outcome is distinct from 'added' then raise exception 'start_bundle_booking: payment % was refused (%)', v_place, v_outcome; end if;
  end loop;
  return query select 'joined'::text, v_booking;
end
$$;

revoke execute on function booking_pair(text, text) from public, anon, authenticated;
revoke execute on function join_booking(uuid, text, uuid[]) from public, anon, authenticated;
revoke execute on function dissolve_booking(uuid) from public, anon, authenticated;
revoke execute on function leave_booking(uuid, uuid, boolean) from public, anon, authenticated;
revoke execute on function merge_bookings(uuid, uuid) from public, anon, authenticated;
revoke execute on function rename_booking(uuid, text) from public, anon, authenticated;
revoke execute on function add_booking_session(uuid, uuid, jsonb) from public, anon, authenticated;
revoke execute on function replace_booking_address(uuid, text, text) from public, anon, authenticated;
revoke execute on function backfill_bookings(uuid[]) from public, anon, authenticated;
revoke execute on function save_booking_ai_result(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function booking_pair(text, text) to service_role;
grant execute on function join_booking(uuid, text, uuid[]) to service_role;
grant execute on function dissolve_booking(uuid) to service_role;
grant execute on function leave_booking(uuid, uuid, boolean) to service_role;
grant execute on function merge_bookings(uuid, uuid) to service_role;
grant execute on function rename_booking(uuid, text) to service_role;
grant execute on function add_booking_session(uuid, uuid, jsonb) to service_role;
grant execute on function replace_booking_address(uuid, text, text) to service_role;
grant execute on function backfill_bookings(uuid[]) to service_role;
grant execute on function save_booking_ai_result(uuid, text, jsonb) to service_role;
revoke execute on function booking_holds_money(bookings), join_booking_as_client(uuid, uuid[]), set_booking_contract(uuid, text),
  add_booking_payment(uuid, jsonb), patch_booking_payment(uuid, text, jsonb), remove_booking_payment(uuid, text),
  set_booking_terms(uuid, jsonb), set_booking_payment_method(uuid, text), move_to_booking(uuid, uuid, text, text, text),
  confirm_booking_sessions(uuid, uuid[], jsonb, text[]),
  start_bundle_booking(uuid, text, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function booking_holds_money(bookings), join_booking_as_client(uuid, uuid[]), set_booking_contract(uuid, text),
  add_booking_payment(uuid, jsonb), patch_booking_payment(uuid, text, jsonb), remove_booking_payment(uuid, text),
  set_booking_terms(uuid, jsonb), set_booking_payment_method(uuid, text), move_to_booking(uuid, uuid, text, text, text),
  confirm_booking_sessions(uuid, uuid[], jsonb, text[]),
  start_bundle_booking(uuid, text, jsonb, jsonb, jsonb, jsonb) to service_role;

select * from backfill_bookings();

notify pgrst, 'reload schema';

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

-- What an email Julian sent teaches the email drafter, worked out as it goes
-- (src/lib/ai/measure-sent.ts): the sentences that are his own rather than a
-- template's or an AI draft's ('' when none are, null for mail from before),
-- how much of the draft it kept (a whole percent, only when one was used),
-- and whether he took it out of what the drafter learns from. Read by the
-- drafter and the Content page alone.
alter table client_messages add column if not exists own_text text;
alter table client_messages add column if not exists kept_share smallint check (kept_share between 0 and 100);
alter table client_messages add column if not exists voice_skip boolean not null default false;

-- Emails he sent elsewhere and added on the Content page for the drafter to
-- learn from. `body` has the names and details already out: the email as
-- pasted is never stored, and nothing ties one to a project.
create table if not exists voice_examples (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('first-contact', 'quote', 'booking', 'planning', 'delivery', 'after', 'reply')),
  body text not null check (char_length(body) between 1 and 20000),
  added_at timestamptz not null default now()
);
alter table voice_examples enable row level security;
revoke all on voice_examples from anon, authenticated;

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
