---
name: pr-review
description: Review a Shopify PR using local Git branches and identify only critical or important issues that should be fixed before merging.
---
# pr-review
Shopify PR Critical Review
Purpose
Review a Shopify PR using local Git branches and identify only critical or important issues that should be fixed before merging.
The reviewer must not modify code. The output should be Markdown that can be copied directly into GitHub PR comments.
Inputs
The user will provide:
PR URL
Base branch
Development branch
Example:
PR URL: <PR_URL>
Base branch: <BASE_BRANCH>
Development branch: <DEV_BRANCH>
GitHub Authentication
GitHub credentials may not be available.
Do not attempt to authenticate with:
GitHub
GitKraken
GitHub CLI requiring authentication
Any external GitHub integration
Use the locally available Git repository and Git commands to determine the PR changes.
Recommended commands:
git fetch --all --prune
git diff --name-only <BASE_BRANCH>...<DEV_BRANCH>
git diff <BASE_BRANCH>...<DEV_BRANCH>
If branches are not available locally, inspect available remotes/branches and use the safest available local Git comparison.
Review Scope
Review only files and code changed by the PR.
Do not perform a general codebase review.
Do not review unrelated existing code unless the PR change directly interacts with it and creates a problem.
Criticality Rule
This is a critical-only review.
Report an issue only when it is important enough that the developer should reasonably fix it before the PR is merged.
Report
Bugs
Liquid syntax or rendering issues
JavaScript syntax/runtime issues
ADA/accessibility violations
Meaningful performance problems
Shopify-specific implementation problems
Broken responsive behavior
Security or data-handling problems
Significant code duplication that creates maintenance or functional risk
Incorrect or inefficient implementation that can materially affect the store
Architectural problems that should be addressed before merging
Do NOT report
Minor code improvements
Formatting preferences
Cosmetic changes
Personal coding preferences
Suggestions that do not provide meaningful value
Minor refactoring opportunities
Nitpicks
Code that is already acceptable
Theoretical issues without a realistic impact
If something is merely “nice to have”, do not comment.
Shopify Liquid Review
Check for:
Repeated Liquid values
If the same complex Liquid expression is repeatedly used, consider whether a variable should be created.
Example:
product.metafields.custom.value
could potentially become:
{% assign custom_value = product.metafields.custom.value %}
Only report this when the repetition is meaningful and creates a real maintainability/readability problem.
Liquid best practices
Check for:
Unnecessary loops
Missing loop limits where relevant
Repeated expensive Liquid operations
Unnecessary object/property lookups
Incorrect filters
Unsafe assumptions about nullable values
Incorrect Liquid syntax
Unnecessary duplicated Liquid logic
Poor variable reuse
Logic that could cause incorrect storefront output
Do not recommend refactoring simply because another implementation is possible.
Section and Snippet Architecture
Check large or complex section changes.
If a section contains a substantial reusable/self-contained block that should reasonably be a snippet, report it when keeping it inside the section creates a meaningful readability or reusability problem.
Preferred pattern:
{% render 'component-name', ... %}
Do not recommend creating snippets for tiny pieces of code where it would add unnecessary abstraction.
CSS Review
Check whether the implementation unnecessarily duplicates existing global CSS variables.
Look for existing variables in places such as:
theme.liquid
<head> styles
Global CSS files
Existing theme variables
For example, if an existing font variable is available, avoid introducing another hardcoded or duplicate font definition.
Check for:
Duplicate CSS variables
Hardcoded values where an existing project variable should be used
Excessive CSS duplication
Specificity problems
Responsive issues
Accessibility-related styling problems
Unnecessary !important
Broken or conflicting styles
Only report meaningful issues.
JavaScript Review
Check for:
Syntax errors
Runtime errors
Incorrect event handling
Memory leaks
Duplicate event listeners
Unnecessary DOM queries
Poor event delegation
Race conditions
Incorrect asynchronous behavior
Code that can break existing functionality
Prefer the existing project architecture.
If the theme already uses Web Components, check whether a new implementation unnecessarily duplicates functionality that could reasonably use an existing base Web Component.
Do not recommend Web Components merely for stylistic reasons.
jQuery
Identify unnecessary jQuery usage when the same functionality can be implemented using the project’s existing Vanilla JS patterns.
Only report this when:
jQuery is newly introduced unnecessarily
It creates meaningful dependency/maintenance overhead
The existing project already provides an equivalent Vanilla JS/Web Component approach
Do not report existing jQuery code that is outside the PR changes.
Web Components
Prefer existing theme Web Components when appropriate.
Check whether the PR:
Duplicates functionality already implemented by a base Web Component
Creates unnecessary custom event/listener architecture
Could reasonably extend or reuse an existing component
Only report when the duplication creates a meaningful maintainability or architectural problem.
Accessibility / ADA
Check changed UI for important accessibility issues, including:
Missing semantic HTML
Incorrect button/link usage
Missing accessible names
Keyboard navigation problems
Focus management issues
Interactive elements that cannot be operated by keyboard
Incorrect ARIA usage
Hidden content that remains accessible incorrectly
Poor form accessibility
Meaningful contrast or focus visibility problems
Images missing meaningful alt attributes where required
Focus on issues that can materially affect accessibility.
Responsive Design
Check changed UI for meaningful responsive problems across:
Mobile
Tablet
Desktop
Report only issues that can cause actual layout/functionality problems.
Performance
Check for meaningful performance problems such as:
Unnecessary repeated DOM operations
Large scripts loaded unnecessarily
Blocking resources
Excessive event listeners
Expensive loops
Repeated Liquid processing
Unnecessary API/network requests
Large duplicated code
Poor image loading behavior
Performance regressions introduced by the PR
Do not report theoretical micro-optimizations.
Review Process
Follow this order:
1. Identify the base and development branches.
2. Determine the changed files using Git.
3. Review the diff only.
4. Understand the surrounding code when necessary.
5. Check each changed file against the critical review criteria.
6. Identify only issues that should be fixed before merge.
7. Do not modify any files.
8. Produce Markdown output.
Comment Quality
Every reported issue must explain:
1. Where the issue is.
2. What is wrong.
3. Why it matters.
4. What should be changed.
Keep comments concise and actionable.
Avoid vague comments such as:
This can be optimized.
Instead explain the specific problem and impact.
Output Format
Return only Markdown suitable for copying into GitHub.
Organize findings by file:
## sections/example.liquid
### Critical
**Line/Code:** <line number or relevant code>
**Issue:** <specific problem>
**Recommendation:** <specific recommended fix and reason>
Only include files that contain an issue.
If multiple issues exist in one file, list them separately.
At the end:
## Summary
**Critical issues:** <number>
**Files affected:** <number>
**Overall:** <No critical issues found / Critical issues require attention>
If there are no critical issues, return:
## Summary
**Critical issues:** 0
**Files affected:** 0
**Overall:** No critical issues found
Do not invent issues to make the review look useful.
Important Rules
DO NOT modify code.
DO NOT create commits.
DO NOT push changes.
DO NOT attempt GitHub authentication.
DO NOT review unrelated files.
DO NOT add minor/nit comments.
DO NOT provide a general code-quality report.
DO NOT suggest changes simply because another approach is possible.
DO NOT report theoretical issues without meaningful impact.
DO report genuine issues that should be addressed before merge.
Output must be Markdown.
Output must be file-wise and directly copyable into GitHub.
