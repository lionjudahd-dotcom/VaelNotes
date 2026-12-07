-- Private notes and team chat (2026-12-06). Applied on top of schema.sql.

-- ---------- private notes ----------
-- notes.visible_to: null means the whole team can see the note. A list of user ids means only those people
-- (and the owner, who always sees everything) can read, edit or find it. Only the owner can change it.
alter table public.notes add column if not exists visible_to uuid[];

create or replace function public.can_see_note(v uuid[]) returns boolean
  language sql stable security definer set search_path = ''
  as $$ select public.my_role() is not null and (public.my_role() = 'owner' or v is null or (select auth.uid()) = any(v)) $$;
revoke execute on function public.can_see_note(uuid[]) from public, anon;
grant execute on function public.can_see_note(uuid[]) to authenticated;

-- Only the owner sets who can see a note; anyone else's insert or update keeps it as it was.
create or replace function public.guard_visibility() returns trigger
  language plpgsql set search_path = ''
  as $$ begin
    if coalesce(public.my_role(), '') <> 'owner' then
      if tg_op = 'INSERT' then new.visible_to := null; else new.visible_to := old.visible_to; end if;
    end if;
    return new;
  end $$;
drop trigger if exists notes_visibility on public.notes;
create trigger notes_visibility before insert or update on public.notes for each row execute function public.guard_visibility();

drop policy if exists notes_read on public.notes;
drop policy if exists notes_update on public.notes;
drop policy if exists notes_delete on public.notes;
create policy notes_read on public.notes for select to authenticated using (public.can_see_note(visible_to));
create policy notes_update on public.notes for update to authenticated
  using (public.my_role() in ('owner', 'editor') and public.can_see_note(visible_to))
  with check (public.my_role() in ('owner', 'editor'));
create policy notes_delete on public.notes for delete to authenticated using (public.my_role() in ('owner', 'editor') and public.can_see_note(visible_to));

-- A note's history follows the note: if you can't see the note, you can't see its old versions.
create or replace function public.can_see_note_id(nid text) returns boolean
  language sql stable security definer set search_path = ''
  as $$ select exists (select 1 from public.notes n where n.id = nid and public.can_see_note(n.visible_to)) $$;
revoke execute on function public.can_see_note_id(text) from public, anon;
grant execute on function public.can_see_note_id(text) to authenticated;

drop policy if exists history_read on public.note_history;
drop policy if exists history_insert on public.note_history;
drop policy if exists history_update on public.note_history;
drop policy if exists history_delete on public.note_history;
create policy history_read on public.note_history for select to authenticated using (public.can_see_note_id(note_id));
create policy history_insert on public.note_history for insert to authenticated with check (public.my_role() in ('owner', 'editor') and public.can_see_note_id(note_id));
create policy history_update on public.note_history for update to authenticated using (public.my_role() in ('owner', 'editor') and public.can_see_note_id(note_id)) with check (public.my_role() in ('owner', 'editor'));
create policy history_delete on public.note_history for delete to authenticated using (public.my_role() in ('owner', 'editor') and public.can_see_note_id(note_id));

-- ---------- chat ----------
-- One team-wide conversation. Everyone on the team (readers too) can read and post. You can edit or delete your own
-- messages; the owner can delete anyone's. [[links]] in a message point at notes and NPCs.
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now(),
  edited_at timestamptz
);
create index if not exists messages_created on public.messages (created_at desc);
alter table public.messages enable row level security;
grant select, insert, update, delete on public.messages to authenticated;
grant all on public.messages to service_role;

-- Nobody can post as someone else, or move a message to another time.
create or replace function public.guard_message() returns trigger
  language plpgsql set search_path = ''
  as $$ begin
    if tg_op = 'INSERT' then new.user_id := (select auth.uid()); new.created_at := now(); new.edited_at := null;
    else new.user_id := old.user_id; new.created_at := old.created_at; if new.body is distinct from old.body then new.edited_at := now(); end if;
    end if;
    return new;
  end $$;
drop trigger if exists messages_guard on public.messages;
create trigger messages_guard before insert or update on public.messages for each row execute function public.guard_message();

drop policy if exists messages_read on public.messages;
drop policy if exists messages_insert on public.messages;
drop policy if exists messages_update on public.messages;
drop policy if exists messages_delete on public.messages;
create policy messages_read on public.messages for select to authenticated using (public.my_role() is not null);
create policy messages_insert on public.messages for insert to authenticated with check (public.my_role() is not null and user_id = (select auth.uid()));
create policy messages_update on public.messages for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy messages_delete on public.messages for delete to authenticated using (user_id = (select auth.uid()) or public.my_role() = 'owner');

-- Live updates for chat (skipped if already on).
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages') then
    alter publication supabase_realtime add table public.messages;
  end if;
end $$;
