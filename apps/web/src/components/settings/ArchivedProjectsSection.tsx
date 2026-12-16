import { useAtomValue } from "@effect/atom-react";
import { isProjectArchived } from "@t3tools/client-runtime/state/archived-projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useMessages, Var, plural, part } from "gt-react";
import { ArchiveX } from "lucide-react";

import { useEnvironments } from "../../state/environments";
import { useProjects } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

/** Archived projects in the given environments, each with a way back to the sidebar. */
export function ArchivedProjectsSection({
  environmentIds,
}: {
  environmentIds: ReadonlyArray<EnvironmentId>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const projects = useProjects();
  // Every thread shell, hidden ones included (what the removed `useThreadShells` read).
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const { environments } = useEnvironments();
  const updateProject = useAtomCommand(projectEnvironment.update, { reportFailure: false });

  const scopedEnvironmentIds = new Set(environmentIds);
  const archivedProjects = projects
    .filter(
      (project) => isProjectArchived(project) && scopedEnvironmentIds.has(project.environmentId),
    )
    .toSorted((left, right) => (right.archivedAt ?? "").localeCompare(left.archivedAt ?? ""));

  const threadCountByProject = new Map<string, number>();
  for (const thread of threads) {
    const key = `${thread.environmentId}:${thread.projectId}`;
    threadCountByProject.set(key, (threadCountByProject.get(key) ?? 0) + 1);
  }

  if (archivedProjects.length === 0) return null;
  const showEnvironment = environmentIds.length > 1;
  const environmentLabel = (environmentId: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === environmentId)?.label ?? null;

  return (
    <SettingsSection title={gt`Archived projects`}>
      {archivedProjects.map((project) => {
        const threadCount = threadCountByProject.get(`${project.environmentId}:${project.id}`) ?? 0;
        const label = showEnvironment ? environmentLabel(project.environmentId) : null;
        return (
          <SettingsRow
            key={`${project.environmentId}:${project.id}`}
            title={
              <span className="inline-flex items-center gap-2">
                <ProjectFavicon project={project} />
                {project.title}
              </span>
            }
            description={
              <>
                <T>
                  Archived{" "}
                  <Var>
                    {formatRelativeTimeLabel(
                      project.archivedAt ?? project.updatedAt,
                      undefined,
                      messages,
                    )}
                  </Var>
                </T>
                {" · "}
                {gt`${plural(
                  { count: threadCount },
                  {
                    one: part`${{ count: threadCount }} thread`,
                    other: part`${{ count: threadCount }} threads`,
                  },
                )}`}
                {label ? ` · ${label}` : null}
                {` · ${project.workspaceRoot}`}
              </>
            }
            control={
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="shrink-0"
                aria-label={gt`Unarchive project ${{ title: project.title }}`}
                onClick={() => {
                  void (async () => {
                    const result = await updateProject({
                      environmentId: project.environmentId,
                      input: { projectId: project.id, archived: false },
                    });
                    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                      const error = squashAtomCommandFailure(result);
                      toastManager.add(
                        stackedThreadToast({
                          type: "error",
                          title: gt`Failed to unarchive project`,
                          description:
                            error instanceof Error ? error.message : gt`An error occurred.`,
                        }),
                      );
                    }
                  })();
                }}
              >
                <ArchiveX className="size-3.5" />
                <span>
                  <T>Unarchive</T>
                </span>
              </Button>
            }
          />
        );
      })}
    </SettingsSection>
  );
}
