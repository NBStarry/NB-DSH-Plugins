import { z } from 'zod';
import { requests, progressPatchSchema, imageInputSchema } from './contract.js';

const schemas = {
  board_post: requests.postUserMessage.pick({ message:true, mentions:true }).extend({ kind:z.enum(['brief','update','discussion','decision']).optional(), images:z.array(imageInputSchema).max(4).optional() }),
  board_read: z.strictObject({ sinceSeq:z.int().nonnegative().optional(), limit:z.int().min(1).max(50).optional() }),
  team_progress_update: progressPatchSchema,
  team_progress_read: z.strictObject({}),
};
const descriptions = {
  board_post:'Post to the public Team discussion. Mentioned teammates may wake; unaddressed posts do not notify anyone. Attached images also appear in visual progress.',
  board_read:'Read recent Team discussion posts or page forward after sinceSeq. Default: 20 posts.',
  team_progress_update:'Record a milestone, capture a visual snapshot, or update a progress group. Only the Lead may replace groups, title or goal.',
  team_progress_read:'Read the Team goal, progress groups, milestones, visual snapshots and current revision.',
};
export function installBoardTools(ctx,board) {
  const installed = new Map();
  const install = agent => {
    if (installed.has(agent) || !board.membership(agent)) return;
    const dispose = agent.ctx.effect(function* () {
      for (const [name,schema] of Object.entries(schemas)) {
        const { $schema, ...parameters } = z.toJSONSchema(schema,{io:'input'});
        yield agent.ctx.tools.register({ name,description:descriptions[name],parameters,
          output:{schema:{},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},
          execute(input,exec) {
            if (exec.agent !== agent) throw new Error('Invalid Team Board caller.');
            const args = schema.parse(input), m = board.requireMember(agent);
            switch (name) {
              case 'board_read': return board.read(agent,args);
              case 'board_post': return board.post(agent,args,{signal:AbortSignal.any([exec.signal,board.board.life.signal])});
              case 'team_progress_update': return board.progress(agent,args,AbortSignal.any([exec.signal,board.board.life.signal]));
              case 'team_progress_read': {
                const { overview, latestBoardSeq } = board.state(m.id);
                return { overview, latestBoardSeq, members: ctx.agentTeams.listMembers(m.root), tasks: ctx.agentTeams.listTasks(m.root) };
              }
            }
          },
        }, {when:({agent:caller})=>caller===agent && !!board.membership(agent)});
      }
      yield agent.ctx.systemPrompt.context({ name:'local:team-board', order:976, required:true, interpolate:false,
        text:()=>{
          const member = board.membership(agent);
          if (!member) return '';
          const { latestBoardSeq, overview } = board.state(member.id);
          return `Swarm discussion board: latestBoardSeq=${latestBoardSeq}; goal=${JSON.stringify(overview.goal.slice(0, 240))}. Read before replying; use board_post with @target for directed handoffs. Progress milestones do not complete Team tasks. For interfaces, charts or prototypes, save a PNG/JPG/WebP in the workspace and attach it with team_progress_update({snapshot:{path,caption}}) or board_post({message,images:[{path,caption}]}) so the user can see the result.`;
        },
      });
    });
    installed.set(agent,ctx.effect(()=>dispose));
  };
  ctx.on('agent/created', async ({ agent }) => { await install(agent); });
  ctx.on('agent/disposed',({agent})=>{ const dispose=installed.get(agent); installed.delete(agent); dispose?.(); });
  for (const agent of ctx.agents.list()) install(agent);
}
