-- Book Reader sync: reading position, complete marks and settings. No PDFs.

create table public.reader_books (
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  book_id     text not null,               -- "<file name>:<size in bytes>"
  title       text,
  num_pages   integer,
  page        integer,
  progress    real,
  position    jsonb,                       -- exact spot, as saved by the app
  position_at timestamptz not null default 'epoch',
  complete    boolean not null default false,
  complete_at timestamptz not null default 'epoch',
  primary key (user_id, book_id)
);

create table public.reader_settings (
  user_id     uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  settings    jsonb not null default '{}',
  updated_at  timestamptz not null default now()
);

-- Each account can only see and change its own rows.
alter table public.reader_books enable row level security;
alter table public.reader_settings enable row level security;

create policy "own reader books" on public.reader_books for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own reader settings" on public.reader_settings for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

revoke all on public.reader_books, public.reader_settings from anon, authenticated;
grant select, insert, update, delete on public.reader_books, public.reader_settings to authenticated;

-- If two devices save at once, the most recent change wins, whichever arrives last.
create function public.reader_books_keep_newest() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.position_at := least(new.position_at, now());
  new.complete_at := least(new.complete_at, now());
  if tg_op = 'UPDATE' then
    if new.position_at < old.position_at then
      new.page := old.page;
      new.progress := old.progress;
      new.position := old.position;
      new.position_at := old.position_at;
    end if;
    if new.complete_at < old.complete_at then
      new.complete := old.complete;
      new.complete_at := old.complete_at;
    end if;
  end if;
  return new;
end $$;

create function public.reader_settings_keep_newest() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := least(new.updated_at, now());
  if tg_op = 'UPDATE' and new.updated_at < old.updated_at then
    return old;
  end if;
  return new;
end $$;

create trigger reader_books_keep_newest before insert or update on public.reader_books
  for each row execute function public.reader_books_keep_newest();
create trigger reader_settings_keep_newest before insert or update on public.reader_settings
  for each row execute function public.reader_settings_keep_newest();
