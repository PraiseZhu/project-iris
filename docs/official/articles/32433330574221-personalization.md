# Personalization

- id: 32433330574221
- updated_at: 2026-12-09T16:01:25Z
- html_url: https://docs.midjourney.com/hc/en-us/articles/32433330574221-Personalization
- sha256: 69105593cad43d10bfb2dca04cd541d805105a9f5f95aa6c9c2ab21f4f371193

### Create custom image styles with Personalization profiles using --p

The Midjourney website has a new look! We've updated this article, but other articles may still show the older layout during the transition.
## What is Personalization?

Personalization acts like a style assistant for your image creations. By liking or selecting images, Midjourney gets to know what kind of aesthetics you love and uses that information to generate images tailored to your personal tastes and unique style.
Personalization is compatible with Midjourney versions 6 and later.
To create a style using a specific collection of images, check out our Moodboards article.
## Unlocking Personalization

Unlocking a profile is the first step to using Personalization. 
Here’s how to create a profile:
- Visit the  Personalize page.

- Click the Create your first profile button.

- You’ll see a grid of images. Click on the images you like the best.

- Scroll down and keep picking your favorites.

- As you choose, watch the progress bar move at the top of the page. Once you’ve selected enough images, your profile will unlock.

To get the most out of your Personalization profiles, we recommend spending more time selecting images. The more images you pick, the better Midjourney gets at tailoring the images to your style.
You can create multiple profiles for V8.X; however, there is currently no Global V8 Profile. Your Global V7 Profile works in V8.1 and V8.2. V8.X profiles are currently not compatible with V7.
## Using Personalization

- Click the Personalization menu under the Imagine bar to select profiles to add to your prompt. If you have a profile ID or code, you can also add --p pID or --p code to the end of your prompt.
By default, Midjourney's own base style is selected when no other profiles are used. To use one of your profiles, add a check to the box across from the profile.

#### Using Multiple Profiles

If you add more than one Personalization profile, Midjourney blends them together. Each profile has its own slider on the left side of the menu. Adjust the sliders to control how much each profile contributes to the mix. You can choose to make some profiles stronger or weaker than the others. 
The Stylize slider at the bottom of the menu controls how strongly the combined mix of profiles influences your results.

- Add --p to the end of your prompt in Discord. This will automatically apply your default Personalization profile to your prompt.
To use a specific Personalization profile, copy its ID from your Personalize page with the copy  icon and add it to the end of your prompt (example: --p pID). You can also use a specific code --p code from a previous prompt.

## Personalization Profiles

Create and manage your Personalization profiles on the Personalize page from the main website navigation menu.
You can create multiple Personalization profiles, each with a different style or look. Each one has a unique ID that generates a code when used in your prompts.

#### Global Profile

V6, V7, and Niji 6–8 each have a Global Personalization Profile, which is your default profile for that version. Add --p to any prompt to use it. 
Note: V8.X doesn't have a Global Profile. Instead, --p uses whichever V8.X profile is marked as your default on the Personalization menu under the Imagine bar.
 Liking images from other members on the Explore page will influence your Global Profiles. Check which version the liked image was made with to see which Global Profile it will affect.
#### Additional Profiles

You can create extra Personalization profiles to focus on specific styles or different aesthetics than your Global Profile by clicking the  New Profile button. New Personalization profiles will be based on your default version setting, so if you want to create a new V6 Personalization profile, make sure V6 is set as your default version in your settings. 
If you Rank Image Aesthetics from the Tasks page, this information will automatically apply to your Global Profile. To personalize a different one, locate it on your Personalize page and click its name.
## Personalization Codes

Your Personalization profiles can grow and change as you keep liking and selecting more images. As it updates, it will generate new codes that act like labels for the different versions.
Copy the ID from your Personalization profile to use the latest version. To find older codes, you can use the /list_personalize_codes command in Discord or revisit your previous prompts to see the codes you used before.
Note: When using a Personalization profile ID it will automatically convert from --p pID to --p code when you submit your prompt.
## Managing Your Personalization Profiles

You can manage your Personalization profiles by renaming or deleting them. To do this, click the three-dot  icon and use the pencil  button to rename it or the trash can  button to delete it.
When you delete a Personalization profile it disappears from the list, and you won't be able to add any new data to it. However, any codes that were already created will still work, allowing you to continue using its style in future prompts.
Note: You cannot delete Global Profiles.

Click the copy  icon to copy the profile's ID to your clipboard.
The Add to prompt button will add the profile to your prompt in the Imagine bar.
## Stylize with Personalization

When using Personalization, the stylize parameter controls how much of your Personalization is applied to the images. A lower stylize value will limit the Personalization, while a higher value will increase it. The stylize parameter accepts values from 0 to 1000. The default is 100.

Need Help Getting Started?

Getting Started Guide
