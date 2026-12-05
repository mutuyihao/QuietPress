begin;

do $$
declare
  role_name text;
  column_name text;
begin
  foreach role_name in array array['anon','authenticated'] loop
    foreach column_name in array array['author_email','author_website','ip_hash'] loop
      if has_column_privilege(role_name, 'public.comments', column_name, 'SELECT') then
        raise exception '% can read private comment column %', role_name, column_name;
      end if;
    end loop;
  end loop;
end;
$$;

insert into public.posts (id,title,slug,content_markdown,status,published_at)
values ('da7ada7a-0000-4000-8000-000000000020','Comments','rpc-comment-test','Body','published',now());

set local role anon;
insert into public.comments (id,post_id,author_name,content,status,author_email)
values ('da7ada7a-0000-4000-8000-000000000021','da7ada7a-0000-4000-8000-000000000020','Reader','Submitted','pending','test@example.invalid');
do $$
begin
  if exists (select id from public.comments where id='da7ada7a-0000-4000-8000-000000000021') then
    raise exception 'A pending comment was visible to anonymous readers';
  end if;
end;
$$;
reset role;

update public.comments set status='approved' where id='da7ada7a-0000-4000-8000-000000000021';
set local role anon;
do $$
begin
  if public.get_public_comment_tree('da7ada7a-0000-4000-8000-000000000020')->0->>'content' is distinct from 'Submitted' then
    raise exception 'Public comment tree should return the approved content';
  end if;
end;
$$;
rollback;
