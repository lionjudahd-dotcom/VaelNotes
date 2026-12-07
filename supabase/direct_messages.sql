-- Direct messages (2026-12-07). Applied on top of private_notes_and_chat.sql. Safe to run more than once.
-- messages.to_user: null means the team chat. A user id means a private message between the sender and that person.
-- Only those two can read it; not even the owner can read other people's direct messages.

alter table public.messages add column if not exists to_user uuid references auth.users(id) on delete cascade;
create index if not exists messages_to_user on public.messages (to_user, created_at desc);

-- A message can't be moved to another conversation after it is sent.
create or replace function public.guard_message() returns trigger
  language plpgsql set search_path = ''
  as $$ begin
    if tg_op = 'INSERT' then new.user_id := (select auth.uid()); new.created_at := now(); new.edited_at := null;
    else new.user_id := old.user_id; new.created_at := old.created_at; new.to_user := old.to_user;
      if new.body is distinct from old.body then new.edited_at := now(); end if;
    end if;
    return new;
  end $$;

drop policy if exists messages_read on public.messages;
drop policy if exists messages_insert on public.messages;
drop policy if exists messages_update on public.messages;
drop policy if exists messages_delete on public.messages;
-- Team messages: everyone on the team. Direct messages: only the sender and the person they were sent to.
create policy messages_read on public.messages for select to authenticated using (
  public.my_role() is not null and (to_user is null or user_id = (select auth.uid()) or to_user = (select auth.uid())));
-- You can only send as yourself, and a direct message must go to someone on the team (not yourself).
create policy messages_insert on public.messages for insert to authenticated with check (
  public.my_role() is not null and user_id = (select auth.uid())
  and (to_user is null or (to_user <> (select auth.uid()) and exists (select 1 from public.members m where m.user_id = to_user))));
create policy messages_update on public.messages for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
-- You can delete your own messages; the owner can also delete anyone's team-chat messages.
create policy messages_delete on public.messages for delete to authenticated using (
  user_id = (select auth.uid()) or (public.my_role() = 'owner' and to_user is null));
