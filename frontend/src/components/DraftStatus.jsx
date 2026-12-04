import { useEffect, useId, useRef } from 'react';
import { toast } from 'sonner';
import { useLanguage } from '../context/LanguageContext';
import { DRAFT_NOTICE_DURATION } from '../lib/localDraft';

export function DraftStatus({status}) {
  const {t} = useLanguage();
  const id = useId();
  const lastMessage = useRef(null);
  const message = status === 'saved' ? t('draftSaved') : status === 'error' ? t('draftSaveFailed') : null;

  useEffect(() => () => {
    lastMessage.current = null;
    toast.dismiss(id);
  }, [id]);

  useEffect(() => {
    if (status === 'idle') {
      if (lastMessage.current) toast.dismiss(id);
      lastMessage.current = null;
    } else if (message && message !== lastMessage.current) {
      lastMessage.current = message;
      const notify = status === 'error' ? toast.warning : toast.success;
      notify(message, {id, duration: DRAFT_NOTICE_DURATION});
    }
  }, [id, status, message]);

  return null;
}
