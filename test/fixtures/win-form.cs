using System;
using System.Drawing;
using System.Windows.Forms;

namespace ZhiliaoTestForm
{
    public class MainForm : Form
    {
        public TextBox InputBox;
        public Button SayButton;
        public Label ResultLabel;

        public MainForm()
        {
            Text = "Zhiliao UIA Test Form";
            Width = 440;
            Height = 240;
            StartPosition = FormStartPosition.CenterScreen;

            InputBox = new TextBox();
            InputBox.Name = "InputBox";
            InputBox.Location = new Point(20, 20);
            InputBox.Width = 380;

            SayButton = new Button();
            SayButton.Name = "SayButton";
            SayButton.Text = "Say";
            SayButton.Location = new Point(20, 56);
            SayButton.Width = 110;

            ResultLabel = new Label();
            ResultLabel.Name = "ResultLabel";
            ResultLabel.Text = "ready";
            ResultLabel.AutoSize = false;
            ResultLabel.Location = new Point(20, 100);
            ResultLabel.Width = 380;
            ResultLabel.Height = 28;

            SayButton.Click += delegate(object sender, EventArgs args)
            {
                ResultLabel.Text = "clicked:" + InputBox.Text;
            };

            Controls.Add(InputBox);
            Controls.Add(SayButton);
            Controls.Add(ResultLabel);
        }

        [STAThread]
        public static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }
}
