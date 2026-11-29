import { boolean, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { communities } from "./communities";
import type { Community } from "./communities";
import { users } from "./users";
import type { User } from "./users";

export const polls = pgTable("polls", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  category: text("category").notNull(),
  creatorId: integer("creator_id").notNull().references(() => users.id),
  startDate: timestamp("start_date").notNull(),
  endDate: timestamp("end_date").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  allowExtension: boolean("allow_extension").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  visibility: text("visibility").notNull().default("public"),
  showResults: boolean("show_results").notNull().default(false),
  allowComments: boolean("allow_comments").notNull().default(true),
  requireVerification: boolean("require_verification").notNull().default(false),
  pollType: text("poll_type").notNull().default("singleChoice"),
  communityMode: boolean("community_mode").notNull().default(false), // Indicates if creator name is hidden with "community"

  // Community visibility
  communityId: integer("community_id").references(() => communities.id, { onDelete: "set null" }), // If set, poll is only visible to community members
});

export const pollOptions = pgTable("poll_options", {
  id: serial("id").primaryKey(),
  pollId: integer("poll_id").notNull().references(() => polls.id),
  text: text("text").notNull(),
  order: integer("order").notNull(),
});

export const votes = pgTable("votes", {
  id: serial("id").primaryKey(),
  pollId: integer("poll_id").notNull().references(() => polls.id),
  userId: integer("user_id").notNull().references(() => users.id),
  optionId: integer("option_id").notNull().references(() => pollOptions.id),
  comment: text("comment"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const comments = pgTable("comments", {
  id: serial("id").primaryKey(),
  pollId: integer("poll_id").notNull().references(() => polls.id),
  userId: integer("user_id").notNull().references(() => users.id),
  text: text("text").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Poll notifications for community members
export const pollNotifications = pgTable("poll_notifications", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  pollId: integer("poll_id").notNull().references(() => polls.id, { onDelete: "cascade" }),
  read: boolean("read").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  pollNotificationUnique: uniqueIndex('poll_notification_unique').on(table.userId, table.pollId),
}));

// Gov.gr Ballot Votes (for verified voting via Solemn Declaration)
export const ballotVotes = pgTable("ballot_votes", {
  id: serial("id").primaryKey(),
  pollId: integer("poll_id").notNull().references(() => polls.id, { onDelete: "cascade" }),
  voterHash: text("voter_hash").notNull(), // SHA256(AFM + SALT) - never store raw AFM
  fileHash: text("file_hash").notNull().unique(), // SHA256 of PDF - prevents duplicate uploads
  voteChoice: text("vote_choice").notNull(),
  signerName: text("signer_name"), // Certificate signer for audit trail
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  pollVoterUnique: uniqueIndex('ballot_poll_voter_unique').on(table.pollId, table.voterHash),
}));

// Survey Poll Tables (Δημοσκοπική Ψηφοφορία)
export const pollQuestions = pgTable("poll_questions", {
  id: serial("id").primaryKey(),
  pollId: integer("poll_id").notNull().references(() => polls.id),
  text: text("text").notNull(),
  questionType: text("question_type").notNull(), // "singleChoice", "multipleChoice", "ordering"
  order: integer("order").notNull(),
  parentId: integer("parent_id"), // Self-reference for nested questions
  parentAnswerId: integer("parent_answer_id"), // Which answer triggers this question
  required: boolean("required").notNull().default(true),
});

export const pollAnswers = pgTable("poll_answers", {
  id: serial("id").primaryKey(),
  questionId: integer("question_id").notNull().references(() => pollQuestions.id),
  text: text("text").notNull(),
  order: integer("order").notNull(),
});

export const pollUserResponses = pgTable("poll_user_responses", {
  id: serial("id").primaryKey(),
  pollId: integer("poll_id").notNull().references(() => polls.id),
  questionId: integer("question_id").notNull().references(() => pollQuestions.id),
  userId: integer("user_id").notNull().references(() => users.id),
  answerId: integer("answer_id").references(() => pollAnswers.id), // can be null for ordering type
  answerValue: jsonb("answer_value"), // For ordering or multiple choice responses
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const pollsRelations = relations(polls, ({ one, many }) => ({
  creator: one(users, {
    fields: [polls.creatorId],
    references: [users.id],
  }),
  community: one(communities, {
    fields: [polls.communityId],
    references: [communities.id],
  }),
  options: many(pollOptions),
  votes: many(votes),
  comments: many(comments),
  notifications: many(pollNotifications),
}));

export const pollOptionsRelations = relations(pollOptions, ({ one, many }) => ({
  poll: one(polls, {
    fields: [pollOptions.pollId],
    references: [polls.id],
  }),
  votes: many(votes),
}));

export const votesRelations = relations(votes, ({ one }) => ({
  poll: one(polls, {
    fields: [votes.pollId],
    references: [polls.id],
  }),
  user: one(users, {
    fields: [votes.userId],
    references: [users.id],
  }),
  option: one(pollOptions, {
    fields: [votes.optionId],
    references: [pollOptions.id],
  }),
}));

export const commentsRelations = relations(comments, ({ one }) => ({
  poll: one(polls, {
    fields: [comments.pollId],
    references: [polls.id],
  }),
  user: one(users, {
    fields: [comments.userId],
    references: [users.id],
  }),
}));

export const pollNotificationsRelations = relations(pollNotifications, ({ one }) => ({
  user: one(users, {
    fields: [pollNotifications.userId],
    references: [users.id],
  }),
  poll: one(polls, {
    fields: [pollNotifications.pollId],
    references: [polls.id],
  }),
}));

export const ballotVotesRelations = relations(ballotVotes, ({ one }) => ({
  poll: one(polls, {
    fields: [ballotVotes.pollId],
    references: [polls.id],
  }),
}));

export const pollQuestionsRelations = relations(pollQuestions, ({ one, many }) => ({
  poll: one(polls, {
    fields: [pollQuestions.pollId],
    references: [polls.id],
  }),
  parentQuestion: one(pollQuestions, {
    fields: [pollQuestions.parentId],
    references: [pollQuestions.id],
  }),
  parentAnswer: one(pollAnswers, {
    fields: [pollQuestions.parentAnswerId],
    references: [pollAnswers.id],
  }),
  answers: many(pollAnswers),
  responses: many(pollUserResponses),
  childQuestions: many(pollQuestions, { relationName: "childToParent" }),
}));

export const pollAnswersRelations = relations(pollAnswers, ({ one, many }) => ({
  question: one(pollQuestions, {
    fields: [pollAnswers.questionId],
    references: [pollQuestions.id],
  }),
  responses: many(pollUserResponses),
  childQuestions: many(pollQuestions, { relationName: "answerToQuestion" }),
}));

export const pollUserResponsesRelations = relations(pollUserResponses, ({ one }) => ({
  poll: one(polls, {
    fields: [pollUserResponses.pollId],
    references: [polls.id],
  }),
  question: one(pollQuestions, {
    fields: [pollUserResponses.questionId],
    references: [pollQuestions.id],
  }),
  user: one(users, {
    fields: [pollUserResponses.userId],
    references: [users.id],
  }),
  answer: one(pollAnswers, {
    fields: [pollUserResponses.answerId],
    references: [pollAnswers.id],
  }),
}));

export const insertPollNotificationSchema = createInsertSchema(pollNotifications).omit({ id: true, createdAt: true });

export const insertPollSchema = createInsertSchema(polls)
  .omit({ id: true, createdAt: true })
  .extend({
    // We store dates as strings in the form and transform them to Date when submitting
    startDate: z.union([
      z.string().transform(str => {
        const date = new Date(str);
        if (isNaN(date.getTime())) {
          throw new Error('Invalid start date format');
        }
        return date;
      }),
      z.date()
    ]),
    endDate: z.union([
      z.string().transform(str => {
        const date = new Date(str);
        if (isNaN(date.getTime())) {
          throw new Error('Invalid end date format');
        }
        return date;
      }),
      z.date()
    ]),
    startTime: z.string().optional(),
    endTime: z.string().optional(),
  });

export const insertPollOptionSchema = createInsertSchema(pollOptions).omit({ id: true });

export const insertVoteSchema = createInsertSchema(votes).omit({ id: true, createdAt: true });

export const insertCommentSchema = createInsertSchema(comments).omit({ id: true, createdAt: true });

// Survey Poll Insert Schemas
export const insertPollQuestionSchema = createInsertSchema(pollQuestions).omit({ id: true });

export const insertPollAnswerSchema = createInsertSchema(pollAnswers).omit({ id: true });

export const insertPollUserResponseSchema = createInsertSchema(pollUserResponses).omit({ id: true, createdAt: true });

// Poll with options schema for creation
export const createPollSchema = z.object({
  poll: insertPollSchema.extend({
    // Make these optional so they can be removed after processing
    startTime: z.string().optional(),
    endTime: z.string().optional(),
  }),
  options: z.array(z.object({
    text: z.string().min(1),
    order: z.number(),
  })),
  // Allow for holding these values outside the poll object during form processing
  startTime: z.string().optional(),
  endTime: z.string().optional()
});

// Survey poll schema for creation
export const createSurveyPollSchema = z.object({
  poll: insertPollSchema.extend({
    startTime: z.string().optional(),
    endTime: z.string().optional(),
    pollType: z.literal("surveyPoll"),
  }),
  questions: z.array(z.object({
    id: z.number().optional(), // Frontend temp ID for mapping
    text: z.string().min(1, { message: "Το κείμενο της ερώτησης είναι υποχρεωτικό" }),
    questionType: z.enum(["singleChoice", "multipleChoice", "ordering"], {
      errorMap: () => ({ message: "Ο τύπος της ερώτησης είναι υποχρεωτικός" })
    }),
    required: z.boolean().default(true),
    order: z.number(),
    parentId: z.number().optional(),
    parentAnswerId: z.number().optional(),
    answers: z.array(z.object({
      id: z.number().optional(), // Frontend temp ID for React keys
      text: z.string().min(1, { message: "Το κείμενο της απάντησης είναι υποχρεωτικό" }),
      order: z.number(),
    })).min(2, { message: "Χρειάζονται τουλάχιστον δύο επιλογές απάντησης" }),
  })).min(1, { message: "Χρειάζεται τουλάχιστον μια ερώτηση" }),
  // Allow for holding these values outside the poll object during form processing
  startTime: z.string().optional(),
  endTime: z.string().optional()
});

export type InsertPollNotification = z.infer<typeof insertPollNotificationSchema>;

export type InsertPoll = z.infer<typeof insertPollSchema>;

export type InsertPollOption = z.infer<typeof insertPollOptionSchema>;

export type InsertVote = z.infer<typeof insertVoteSchema>;

export type InsertComment = z.infer<typeof insertCommentSchema>;

export type InsertPollQuestion = z.infer<typeof insertPollQuestionSchema>;

export type InsertPollAnswer = z.infer<typeof insertPollAnswerSchema>;

export type InsertPollUserResponse = z.infer<typeof insertPollUserResponseSchema>;

export type CreatePoll = z.infer<typeof createPollSchema>;

export type CreateSurveyPoll = z.infer<typeof createSurveyPollSchema>;

export type PollNotification = typeof pollNotifications.$inferSelect;

export type Poll = typeof polls.$inferSelect;

export type PollOption = typeof pollOptions.$inferSelect;

export type Vote = typeof votes.$inferSelect;

export type Comment = typeof comments.$inferSelect;

export type PollQuestion = typeof pollQuestions.$inferSelect;

export type PollAnswer = typeof pollAnswers.$inferSelect;

export type PollUserResponse = typeof pollUserResponses.$inferSelect;

export type BallotVote = typeof ballotVotes.$inferSelect;

// Extended types
export type PollWithOptions = Poll & {
  options: PollOption[];
  creator: User;
  voteCount: number;
  userVoted?: boolean;
  community?: Community;
};

// Survey poll extended types
export type PollQuestionWithAnswers = PollQuestion & {
  answers: PollAnswer[];
  childQuestions?: PollQuestionWithAnswers[];
};

export type PollWithQuestions = Poll & {
  questions: PollQuestionWithAnswers[];
  creator: User;
  voteCount: number;
  userVoted?: boolean;
};
