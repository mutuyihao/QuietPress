-- Import data and its durable acknowledgement commit together. Receipts are
-- deployment state: deliberately excluded from portable content backups.
CREATE TABLE public.import_operations (
  editor_id uuid NOT NULL, operation_id uuid NOT NULL,
  request_hash text NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
  attempt_id uuid NOT NULL, media_result jsonb NOT NULL, media_provider text,
  state text NOT NULL CHECK(state IN ('pending','committed')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(editor_id,operation_id)
);
ALTER TABLE public.import_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.import_operations FROM public,anon,authenticated,service_role;

CREATE FUNCTION public.quietpress_check_import_editor(editor_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF editor_id IS NULL
     OR (auth.role() IS DISTINCT FROM 'service_role' AND editor_id IS DISTINCT FROM auth.uid())
     OR NOT EXISTS(SELECT 1 FROM public.admin_profiles a JOIN auth.users u ON u.id=a.user_id
       WHERE a.user_id=editor_id AND a.role='admin' AND u.deleted_at IS NULL
         AND (u.banned_until IS NULL OR u.banned_until<=statement_timestamp())) THEN
    RAISE EXCEPTION 'Administrator required' USING ERRCODE='42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.quietpress_check_import_editor(uuid) FROM public,anon,authenticated,service_role;

CREATE FUNCTION public.quietpress_import_receipt(editor_id uuid,operation_id uuid,request_hash text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE receipt public.import_operations;
BEGIN
  PERFORM public.quietpress_check_import_editor(editor_id);
  IF operation_id IS NULL OR request_hash IS NULL OR request_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid import receipt request' USING ERRCODE='22023';
  END IF;
  SELECT * INTO receipt FROM public.import_operations o
    WHERE o.editor_id=quietpress_import_receipt.editor_id AND o.operation_id=quietpress_import_receipt.operation_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF receipt.request_hash<>request_hash THEN RETURN jsonb_build_object('code','IMPORT_REQUEST_REUSED'); END IF;
  IF receipt.state<>'committed' OR receipt.result IS NULL THEN RAISE EXCEPTION 'Import result is not yet confirmed'; END IF;
  RETURN jsonb_build_object('operationId',receipt.operation_id,'attemptId',receipt.attempt_id,'result',receipt.result,'replayed',true);
END;
$$;
REVOKE ALL ON FUNCTION public.quietpress_import_receipt(uuid,uuid,text) FROM public,anon;
GRANT EXECUTE ON FUNCTION public.quietpress_import_receipt(uuid,uuid,text) TO authenticated,service_role;

CREATE FUNCTION public.quietpress_import_v2(
  payload jsonb,choices jsonb,import_settings boolean,editor_id uuid,
  operation_id uuid,request_hash text,attempt_id uuid,media_result jsonb,media_provider text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE imported jsonb; saved_result jsonb; previous jsonb;
BEGIN
  PERFORM public.quietpress_check_import_editor(editor_id);
  IF operation_id IS NULL OR attempt_id IS NULL OR request_hash IS NULL OR request_hash !~ '^[0-9a-f]{64}$'
     OR jsonb_typeof(media_result) IS DISTINCT FROM 'object'
     OR jsonb_typeof(media_result->'uploaded') IS DISTINCT FROM 'array'
     OR jsonb_typeof(media_result->'failed') IS DISTINCT FROM 'array'
     OR jsonb_typeof(media_result->'skipped') IS DISTINCT FROM 'array'
     OR (media_provider IS NOT NULL AND (length(media_provider)=0 OR length(media_provider)>100)) THEN
    RAISE EXCEPTION 'Invalid import write protocol' USING ERRCODE='22023';
  END IF;
  BEGIN
    -- An ordinary unique insert serializes concurrent claims. Its failure rolls
    -- this complete subtransaction back before any existing receipt is returned.
    INSERT INTO public.import_operations(editor_id,operation_id,request_hash,attempt_id,media_result,media_provider,state)
      VALUES(editor_id,operation_id,request_hash,attempt_id,media_result,media_provider,'pending');
    imported := public.quietpress_import_content(payload,coalesce(choices,'{}'::jsonb),import_settings,editor_id);
    saved_result := jsonb_build_object('database',imported,'media',media_result);
    UPDATE public.import_operations o SET result=saved_result,state='committed'
      WHERE o.editor_id=quietpress_import_v2.editor_id AND o.operation_id=quietpress_import_v2.operation_id;
    RETURN jsonb_build_object('operationId',operation_id,'attemptId',attempt_id,'result',saved_result,'replayed',false);
  EXCEPTION WHEN unique_violation THEN
    previous := public.quietpress_import_receipt(editor_id,operation_id,request_hash);
    IF previous IS NOT NULL THEN RETURN previous; END IF;
    RAISE;
  END;
END;
$$;
REVOKE ALL ON FUNCTION public.quietpress_import_v2(jsonb,jsonb,boolean,uuid,uuid,text,uuid,jsonb,text) FROM public,anon;
GRANT EXECUTE ON FUNCTION public.quietpress_import_v2(jsonb,jsonb,boolean,uuid,uuid,text,uuid,jsonb,text) TO authenticated,service_role;
