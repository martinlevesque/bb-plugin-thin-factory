import { useEffect, useState } from "react";
import {
  experimental_threadDisplayTitle as threadDisplayTitle,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../server/contract";
import type { SkillOption, ThreadOption } from "../shared/model";
import { errorMessage } from "../shared/util";

export function usePromptMentionOptions() {
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();
  const [skills, setSkills] = useState<SkillOption[] | null>(null);
  const [threads, setThreads] = useState<ThreadOption[] | null>(null);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [threadsError, setThreadsError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const result = await rpc.call("skills_list", null);
        if (active) {
          setSkills(result.skills);
          setSkillsError(null);
        }
      } catch (cause) {
        if (active) {
          setSkills([]);
          setSkillsError(errorMessage(cause));
        }
      }
    })();
    void (async () => {
      try {
        const result = await sdk.threads.list({
          archived: false,
          includeHidden: false,
          limit: 200,
        });
        if (active) {
          setThreads(
            result.map((thread) => ({
              id: thread.id,
              projectId: thread.projectId,
              label: threadDisplayTitle(thread),
            })),
          );
          setThreadsError(null);
        }
      } catch (cause) {
        if (active) {
          setThreads([]);
          setThreadsError(errorMessage(cause));
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [rpc, sdk]);

  return { skills, threads, skillsError, threadsError };
}
