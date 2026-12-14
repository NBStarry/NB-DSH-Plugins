// Offline binary fixture. Never contacts Feishu or reads actual CLI credentials.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/socket.h>

extern char **environ;

int main(int argc, char **argv) {
  const char *expected[] = {"task", "tasklists", "get", "--tasklist-guid", "30000000-0000-4000-8000-000000000001", "--as", "user", "--profile", "synthetic-profile", "--format", "json"};
  if (argc != 12) return 51;
  for (int i=0; i<11; ++i) if (strcmp(expected[i], argv[i+1])) return 52;
  char cwd[4096], path[4096];
  const char *home=getenv("HOME"), *search=getenv("PATH");
  if (!home || !strstr(home, "/renew-only-sandbox-") || !search || strcmp(search,"/usr/bin:/bin") || !getcwd(cwd,sizeof(cwd)) || strcmp(cwd,"/")) return 53;
  for (char **e=environ; *e; ++e) if (strncmp(*e,"HOME=",5) && strncmp(*e,"PATH=",5)) return 54;
  int fd=socket(AF_INET,SOCK_STREAM,0); if (fd>=0) close(fd);
  // The parent sandbox denies network*. This fixture does not connect, even on a platform permitting socket().
  if (snprintf(path,sizeof(path),"%s/anonymous-credential",home)>=(int)sizeof(path)) return 55;
  FILE *out=fopen(path,"w"); if (!out) return 56;
  if (fputs("synthetic-renewed",out)<0 || fclose(out)) return 57;
  puts("SYNTHETIC_STDOUT_MUST_NOT_ENTER_DECISION");
  fputs("SYNTHETIC_STDERR_MUST_NOT_ENTER_DECISION\n",stderr);
  return 0;
}
